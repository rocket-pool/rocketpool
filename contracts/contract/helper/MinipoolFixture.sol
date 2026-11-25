// SPDX-License-Identifier: GPL-3.0-only
pragma solidity 0.7.6;

import "../minipool/RocketMinipoolBase.sol";
import "../../interface/dao/protocol/settings/RocketDAOProtocolSettingsMinipoolInterface.sol";
import "../../interface/minipool/RocketMinipoolManagerInterface.sol";

/// @dev Devnet-only implementation for clones seeded by MinipoolFixtureFactory
contract MinipoolFixture is RocketMinipoolBase {
    address private immutable factory;
    RocketStorageInterface private immutable fixtureStorage;
    address private immutable legacyDelegate;

    constructor(RocketStorageInterface _rocketStorage, address _legacyDelegate) {
        factory = msg.sender;
        fixtureStorage = _rocketStorage;
        legacyDelegate = _legacyDelegate;
    }

    modifier onlyFactory() {
        require(msg.sender == factory, "Only fixture factory");
        _;
    }

    function initialiseFixture(address _node) external onlyFactory notSelf {
        require(storageState == StorageState.Undefined, "Already initialised");
        rocketStorage = fixtureStorage;
        rocketMinipoolDelegate = legacyDelegate;
        storageState = StorageState.Uninitialised;
        (bool success, bytes memory result) = legacyDelegate.delegatecall(
            abi.encodeWithSelector(RocketMinipoolInterface.initialise.selector, _node)
        );
        if (!success) {
            assembly {
                revert(add(result, 32), mload(result))
            }
        }
    }

    function seedStaking(uint256 _nodeBond, bytes calldata _pubkey) external onlyFactory notSelf {
        require(storageState == StorageState.Initialised && status == MinipoolStatus.Initialised, "Fixture is not awaiting registration");
        require(
            rocketMinipoolDelegate == legacyDelegate && !useLatestDelegate && rocketMinipoolDelegatePrev == address(0),
            "Fixture must be pinned to v3"
        );
        RocketDAOProtocolSettingsMinipoolInterface settings = RocketDAOProtocolSettingsMinipoolInterface(
            rocketStorage.getAddress(keccak256(abi.encodePacked("contract.address", "rocketDAOProtocolSettingsMinipool")))
        );
        uint256 launchBalance = settings.getLaunchBalance();
        require(_nodeBond < launchBalance, "Invalid fixture bond");
        status = MinipoolStatus.Staking;
        statusBlock = block.number;
        statusTime = block.timestamp;
        nodeDepositBalance = _nodeBond;
        userDepositBalance = launchBalance - _nodeBond;
        userDepositAssignedTime = block.timestamp;
        preLaunchValue = settings.getPreLaunchValue();

        RocketMinipoolManagerInterface manager = RocketMinipoolManagerInterface(
            rocketStorage.getAddress(keccak256(abi.encodePacked("contract.address", "rocketMinipoolManager")))
        );
        manager.incrementNodeStakingMinipoolCount(nodeAddress);
        manager.setMinipoolPubkey(_pubkey);
    }
}
