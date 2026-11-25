import assert from "node:assert/strict";
import { Contract, ZeroAddress, keccak256, parseEther, toBeHex } from "ethers";

import { ethers } from "../../../test-old/_utils/hardhat-runtime";
import { before, describe, expectRevert, it, load } from "../../harness";
import { RocketMinipoolBase__factory, RocketMinipoolDelegate__factory } from "../../harness/bindings/current";
import { getActiveAddress } from "../../harness/deployment";
import { getReleaseArtifact } from "../../harness/releases/catalog";

const factoryName = "minipoolFixtureFactory";
const bond8 = parseEther("8");
const bond16 = parseEther("16");
const pubkey = `0x${"12".repeat(48)}`;
const otherPubkey = `0x${"34".repeat(48)}`;
const salt = toBeHex(1, 32);
const otherSalt = toBeHex(2, 32);

describe("Devnet minipool fixture factory", () => {
    let factoryAddress: string;

    before(async () => {
        const protocol = await load().ensure("current");
        await protocol.nodes.register("node");
        const guardian = await protocol.context.guardian();
        const { chainId } = await ethers.provider.getNetwork();
        const legacy = getReleaseArtifact("1.4", "RocketMinipoolDelegate");
        const deployer = await ethers.getContractFactory("MinipoolFixtureFactory", guardian);
        const factory = await deployer.deploy(protocol.context.deployment.rocketStorageAddress, chainId, legacy.bytecode);
        await factory.waitForDeployment();
        factoryAddress = await factory.getAddress();
        await (await protocol.contracts.rocketDAONodeTrustedUpgrade.connect(guardian).bootstrapUpgrade(
            "addContract", factoryName, deployer.interface.formatJson(), factoryAddress,
        )).wait();
    });

    async function setup() {
        const protocol = await load().ensure("current");
        const guardian = await protocol.context.guardian();
        const factory = await ethers.getContractAt("MinipoolFixtureFactory", factoryAddress, guardian) as Contract;
        const node = await protocol.context.actor("node");
        const nodeAddress = await node.getAddress();
        const pool = await factory.predictAddress(nodeAddress, salt);
        return { protocol, guardian, factory, node, nodeAddress, pool, manager: protocol.contracts.rocketMinipoolManager };
    }

    it("deploys the historical bytecode and registers both bond sizes with the real manager", async () => {
        const { protocol, factory, node, nodeAddress, pool, manager } = await setup();
        const legacy = getReleaseArtifact("1.4", "RocketMinipoolDelegate");
        assert.equal(await ethers.provider.getCode(await factory.legacyDelegate()), legacy.deployedBytecode);

        await (await factory.reserve(nodeAddress, salt, pubkey, bond8)).wait();
        const base = RocketMinipoolBase__factory.connect(pool, node);
        const minipool = RocketMinipoolDelegate__factory.connect(pool, node);
        assert.equal(await base.getEffectiveDelegate(), await factory.legacyDelegate());
        assert.equal(await minipool.getNodeAddress(), nodeAddress);
        assert.equal(await minipool.version(), 3n);
        assert.equal(await minipool.getStatus(), 0n);
        assert.equal(await manager.getMinipoolExists(pool), false);
        assert.equal(await manager.getNodeMinipoolCount(nodeAddress), 0n);
        assert.equal(await factory.reservedPoolByPubkeyHash(keccak256(pubkey)), pool);

        const receipt = await (await factory.register(pool, pubkey)).wait();
        const block = await ethers.provider.getBlock(receipt.blockNumber);
        assert(block);
        assert.equal(await minipool.getStatusBlock(), BigInt(block.number));
        assert.equal(await minipool.getStatusTime(), BigInt(block.timestamp));
        assert.equal(await minipool.getUserDepositAssignedTime(), BigInt(block.timestamp));
        assert.equal(await minipool.getStatus(), 2n);
        assert.equal(await minipool.getDepositType(), 4n);
        assert.equal(await minipool.getNodeDepositBalance(), bond8);
        assert.equal(await minipool.getUserDepositBalance(), parseEther("24"));
        assert.equal(await minipool.getPreLaunchValue(), parseEther("1"));
        assert.equal(await minipool.getFinalised(), false);
        assert.equal(await minipool.getUserDistributed(), false);
        assert.equal(await manager.getMinipoolExists(pool), true);
        assert.equal(await manager.getMinipoolAt(0), pool);
        assert.equal(await manager.getNodeMinipoolAt(nodeAddress, 0), pool);
        assert.equal(await manager.getNodeValidatingMinipoolAt(nodeAddress, 0), pool);
        assert.equal(await manager.getMinipoolPubkey(pool), pubkey);
        assert.equal(await manager.getMinipoolByPubkey(pubkey), pool);
        assert.equal(await manager.getMinipoolWithdrawalCredentials(pool), `0x01${"00".repeat(11)}${pool.slice(2).toLowerCase()}`);
        assert.equal((await factory.reservations(pool)).registered, true);

        const otherPool = await factory.predictAddress(nodeAddress, otherSalt);
        await (await factory.reserve(nodeAddress, otherSalt, otherPubkey, bond16)).wait();
        await (await factory.register(otherPool, otherPubkey)).wait();
        assert.equal(await manager.getNodeActiveMinipoolCount(nodeAddress), 2n);
        assert.equal(await manager.getStakingMinipoolCount(), 2n);
        assert.equal(await manager.getNodeStakingMinipoolCountBySize(nodeAddress, bond8), 1n);
        assert.equal(await manager.getNodeStakingMinipoolCountBySize(nodeAddress, bond16), 1n);
        assert.equal(await protocol.contracts.rocketNodeStaking.getNodeMinipoolETHBorrowed(nodeAddress), parseEther("40"));
        assert.equal(await protocol.contracts.rocketNodeManager.getAverageNodeFee(nodeAddress), await minipool.getNodeFee());

        await (await node.sendTransaction({ to: pool, value: parseEther("32") })).wait();
        await (await minipool.distributeBalance(false)).wait();
        assert.equal(await minipool.getFinalised(), true);
        assert.equal(await manager.getNodeActiveMinipoolCount(nodeAddress), 1n);
        assert.equal(await manager.getStakingMinipoolCount(), 1n);
        assert.equal(await manager.getNodeStakingMinipoolCountBySize(nodeAddress, bond8), 0n);
        assert.equal(await protocol.contracts.rocketNodeStaking.getNodeMinipoolETHBorrowed(nodeAddress), bond16);
    });

    it("enforces reservation identity and rolls back a failed registration for retry", async () => {
        const { protocol, factory, guardian, node, nodeAddress, pool, manager } = await setup();
        const nonGuardian = factory.connect(node) as Contract;
        await expectRevert(() => nonGuardian.reserve(nodeAddress, salt, pubkey, bond8), "temporary guardian");
        await expectRevert(() => factory.reserve(nodeAddress, salt, "0x1234", bond8), "Invalid validator pubkey length");
        await expectRevert(() => factory.reserve(nodeAddress, salt, pubkey, 0), "Invalid fixture bond");
        await expectRevert(() => factory.register(pool, pubkey), "Unknown fixture reservation");
        await (await factory.reserve(nodeAddress, salt, pubkey, bond8)).wait();
        await expectRevert(() => nonGuardian.register(pool, pubkey), "temporary guardian");
        await expectRevert(() => factory.reserve(nodeAddress, otherSalt, pubkey, bond8), "Validator pubkey already reserved");
        await expectRevert(() => factory.reserve(nodeAddress, salt, otherPubkey, bond8), "Fixture address already reserved");
        await expectRevert(() => factory.register(pool, otherPubkey), "Pubkey does not match reservation");
        const clone = await ethers.getContractAt("MinipoolFixture", pool, node);
        await expectRevert(() => clone.seedStaking(bond8, pubkey), "Only fixture factory");
        await expectRevert(() => clone.initialise(protocol.context.deployment.rocketStorageAddress, nodeAddress), "Already initialised");

        const distributor = await protocol.contracts.rocketNodeDistributorFactory.getProxyAddress(nodeAddress);
        await (await guardian.sendTransaction({ to: distributor, value: parseEther("1") })).wait();
        await expectRevert(() => factory.register(pool, pubkey), "Distributor not initialised");
        assert.equal((await factory.reservations(pool)).registered, false);
        assert.equal(await manager.getMinipoolExists(pool), false);
        assert.equal(await manager.getMinipoolByPubkey(pubkey), ZeroAddress);
        assert.equal(await manager.getMinipoolCount(), 0n);
        assert.equal(await manager.getNodeValidatingMinipoolCount(nodeAddress), 0n);
        assert.equal(await RocketMinipoolDelegate__factory.connect(pool, node).getStatus(), 0n);

        await protocol.nodes.initialiseFeeDistributor("node");
        await (await factory.register(pool, pubkey)).wait();
        await expectRevert(() => factory.register(pool, pubkey), "Fixture already registered");
        assert.equal(await manager.getStakingMinipoolCount(), 1n);
    });

    it("supports the operator's v4 upgrade and v3 rollback on the same registered pool", async () => {
        const { protocol, factory, guardian, node, nodeAddress, pool, manager } = await setup();
        await (await factory.reserve(nodeAddress, salt, pubkey, bond8)).wait();
        await (await factory.register(pool, pubkey)).wait();
        const base = RocketMinipoolBase__factory.connect(pool, node);
        const minipool = RocketMinipoolDelegate__factory.connect(pool, node);
        const v3 = await factory.legacyDelegate();
        const v4 = getActiveAddress(protocol.context.deployment, "rocketMinipoolDelegate");

        assert.equal(await minipool.version(), 3n);
        assert.equal(await base.getUseLatestDelegate(), false);
        assert.equal(await base.getDelegate(), v3);
        assert.equal(await base.getPreviousDelegate(), ZeroAddress);
        await expectRevert(() => base.connect(guardian).delegateUpgrade(), "Only the node operator");
        await expectRevert(() => base.delegateRollback(), "Previous delegate contract is not set");

        await (await base.delegateUpgrade()).wait();
        assert.equal(await minipool.version(), 4n);
        assert.equal(await base.getEffectiveDelegate(), v4);
        assert.equal(await base.getPreviousDelegate(), v3);
        assert.equal(await minipool.getStatus(), 2n);
        assert.equal(await minipool.getNodeDepositBalance(), bond8);

        await (await base.delegateRollback()).wait();
        assert.equal(await minipool.version(), 3n);
        assert.equal(await base.getEffectiveDelegate(), v3);
        assert.equal(await base.getPreviousDelegate(), ZeroAddress);
        assert.equal(await minipool.getUserDepositBalance(), parseEther("24"));
        assert.equal(await manager.getMinipoolByPubkey(pubkey), pool);
        assert.equal(await manager.getNodeStakingMinipoolCount(nodeAddress), 1n);
    });

    it("rejects a mismatched chain or replacement delegate bytecode at deployment", async () => {
        const { protocol, guardian } = await setup();
        const { chainId } = await ethers.provider.getNetwork();
        const deployer = await ethers.getContractFactory("MinipoolFixtureFactory", guardian);
        const storage = protocol.context.deployment.rocketStorageAddress;
        await expectRevert(() => deployer.deploy(storage, chainId + 1n, "0x"), "Unexpected fixture chain ID");
        await expectRevert(() => deployer.deploy(storage, chainId, "0x"), "Invalid v3 delegate bytecode");
    });
});
