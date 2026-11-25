// SPDX-License-Identifier: GPL-3.0-only
pragma solidity 0.7.6;
pragma abicoder v2;

import "@openzeppelin/contracts/math/SafeMath.sol";
import "@openzeppelin/contracts/proxy/Clones.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import "./MinipoolFixture.sol";
import "../RocketBase.sol";
import "../../interface/network/RocketNetworkSnapshotsInterface.sol";
import "../../interface/util/AddressSetStorageInterface.sol";

/// @notice Devnet-only factory for registering already-deposited beacon validators as legacy minipools
/// @dev Register this contract as minipoolFixtureFactory in the devnet RocketStorage
contract MinipoolFixtureFactory is RocketBase, ReentrancyGuard {
    using SafeMath for uint256;

    // Creation bytecode of RocketMinipoolDelegate in test/harness/releases/v1.4/artifacts
    bytes32 private constant legacyCreationCodeHash = 0x683a5139863c262c2d49332829c96317f94f7ad17c06f59b0c1a29ef0d09de4c;

    struct Reservation {
        address node;
        uint256 nodeBond;
        bytes32 pubkeyHash;
        bool registered;
    }

    event FixtureReserved(address indexed pool, address indexed node, bytes32 indexed pubkeyHash, uint256 nodeBond);
    event FixtureRegistered(address indexed pool, address indexed node, bytes32 indexed pubkeyHash, uint256 userCapital);

    address public immutable legacyDelegate;
    address public immutable fixtureImplementation;
    mapping(address => Reservation) public reservations;
    mapping(bytes32 => address) public reservedPoolByPubkeyHash;

    constructor(RocketStorageInterface _rocketStorage, uint256 _expectedChainId, bytes memory _legacyCreationCode) RocketBase(_rocketStorage) {
        uint256 chainId;
        assembly {
            chainId := chainid()
        }
        require(chainId == _expectedChainId, "Unexpected fixture chain ID");
        require(keccak256(_legacyCreationCode) == legacyCreationCodeHash, "Invalid v3 delegate bytecode");

        address delegate;
        assembly {
            delegate := create(0, add(_legacyCreationCode, 32), mload(_legacyCreationCode))
        }
        require(delegate != address(0), "Could not deploy v3 delegate");
        legacyDelegate = delegate;
        fixtureImplementation = address(new MinipoolFixture(_rocketStorage, delegate));
    }

    function predictAddress(address _node, bytes32 _salt) public view returns (address) {
        return Clones.predictDeterministicAddress(fixtureImplementation, keccak256(abi.encode(_node, _salt)));
    }

    /// @notice Deploys and initialises a fixture before the external validator deposit
    function reserve(address _node, bytes32 _salt, bytes calldata _pubkey, uint256 _nodeBond)
        external onlyGuardian onlyLatestContract("minipoolFixtureFactory", address(this)) onlyRegisteredNode(_node) nonReentrant returns (address pool)
    {
        require(_pubkey.length == 48, "Invalid validator pubkey length");
        require(_nodeBond == 8 ether || _nodeBond == 16 ether, "Invalid fixture bond");
        bytes32 pubkeyHash = keccak256(_pubkey);
        require(reservedPoolByPubkeyHash[pubkeyHash] == address(0), "Validator pubkey already reserved");
        RocketMinipoolManagerInterface manager = RocketMinipoolManagerInterface(getContractAddress("rocketMinipoolManager"));
        require(manager.getMinipoolByPubkey(_pubkey) == address(0), "Validator pubkey is in use");
        require(reservations[predictAddress(_node, _salt)].node == address(0), "Fixture address already reserved");

        pool = Clones.cloneDeterministic(fixtureImplementation, keccak256(abi.encode(_node, _salt)));
        MinipoolFixture(payable(pool)).initialiseFixture(_node);
        reservations[pool] = Reservation(_node, _nodeBond, pubkeyHash, false);
        reservedPoolByPubkeyHash[pubkeyHash] = pool;
        emit FixtureReserved(pool, _node, pubkeyHash, _nodeBond);
    }

    /// @notice Registers a fixture after the guardian has confirmed the validator and its credentials on the beacon chain
    function register(address _pool, bytes calldata _pubkey)
        external onlyGuardian onlyLatestContract("minipoolFixtureFactory", address(this)) nonReentrant
    {
        Reservation storage reservation = reservations[_pool];
        address node = reservation.node;
        require(node != address(0), "Unknown fixture reservation");
        require(!reservation.registered, "Fixture already registered");
        require(_pubkey.length == 48 && keccak256(_pubkey) == reservation.pubkeyHash, "Pubkey does not match reservation");
        bytes32 existsKey = keccak256(abi.encodePacked("minipool.exists", _pool));
        require(!getBool(existsKey), "Minipool already exists");
        RocketMinipoolManagerInterface manager = RocketMinipoolManagerInterface(getContractAddress("rocketMinipoolManager"));
        require(manager.getMinipoolByPubkey(_pubkey) == address(0), "Validator pubkey is in use");
        uint256 oldActiveCount = manager.getNodeActiveMinipoolCount(node);

        reservation.registered = true;
        setBool(existsKey, true);
        // The staking-count hook can distribute accrued fees using the old node capital split
        MinipoolFixture(payable(_pool)).seedStaking(reservation.nodeBond, _pubkey);
        uint256 userCapital = RocketMinipoolInterface(_pool).getUserDepositBalance();
        addMinipoolToIndexes(_pool, node);
        updateNodeSnapshots(node, oldActiveCount, userCapital);
        emit FixtureRegistered(_pool, node, reservation.pubkeyHash, userCapital);
    }

    function addMinipoolToIndexes(address _pool, address _node) private {
        AddressSetStorageInterface addressSetStorage = AddressSetStorageInterface(getContractAddress("addressSetStorage"));
        addressSetStorage.addItem(keccak256("minipools.index"), _pool);
        addressSetStorage.addItem(keccak256(abi.encodePacked("node.minipools.index", _node)), _pool);
    }

    function updateNodeSnapshots(address _node, uint256 _oldActiveCount, uint256 _userCapital) private {
        RocketNetworkSnapshotsInterface snapshots = RocketNetworkSnapshotsInterface(getContractAddress("rocketNetworkSnapshots"));
        bytes32 matchedKey = keccak256(abi.encodePacked("eth.matched.node.amount", _node));
        uint256 matched = uint256(snapshots.latestValue(matchedKey)).add(_userCapital);
        uint256 activeCount = _oldActiveCount.add(1);
        require(matched <= type(uint224).max && activeCount <= type(uint224).max, "Fixture snapshot overflow");
        snapshots.push(keccak256(abi.encodePacked("minipools.active.count", _node)), uint224(activeCount));
        snapshots.push(matchedKey, uint224(matched));
    }
}
