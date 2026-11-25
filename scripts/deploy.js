import { RocketPoolDeployer } from '../test-old/_helpers/deployer';
import { artifacts } from '../test-old/_utils/artifacts';
import { injectBNHelpers } from '../test-old/_helpers/bn';
import { EtherscanVerifier } from '../test-old/_helpers/verify';
import {
    disposeHardhatRuntime,
    ethers,
    getHardhatRuntime,
    initialiseTestRuntime,
} from '../test-old/_utils/hardhat-runtime';
import { readBuildInfo } from './_helpers/build-info';
import fs from 'fs';
import path from 'path';

const chain = process.env.CHAIN || 'mainnet';
const verify = process.env.VERIFY === 'true' || false;
const preamble = process.env.PREAMBLE || null;
const etherscanApiKey = process.env.ETHERSCAN_API_KEY || null;
const minipoolFixtureChainId = process.env.MINIPOOL_FIXTURE_CHAIN_ID;
const minipoolFixtureArtifact = minipoolFixtureChainId ? artifacts.require('MinipoolFixtureFactory') : null;

const chainOpts = {
    'mainnet': {
        deployer: {
            genesisForkVersion: '0x00000000',
            depositAddress: '0x00000000219ab540356cBB839Cbe05303d7705Fa',
            rocketTokenRPLFixedSupply: '0xb4efd85c19999d84251304bda99e90b92300bd93',
            secondsPerSlot: 12n,
            slotsPerHistoricalRoot: 8192n,
            beaconRootsHistoryBufferLength: 8191n,
            beaconRoots: '0x000F3df6D732807Ef1319fB7B8bB8522d0Beac02',
            forkSlots: [
                74240n * 32n,   // Altair
                144896n * 32n,  // Bellatrix
                194048n * 32n,  // Capella
                269568n * 32n,  // Deneb
                364032n * 32n,  // Electra
                411392n * 32n,  // Fulu
                18446744073709551615n, // Gloas (not configured)
            ]
        },
        deployStorageHelper: false,
        mintDRPL: false,
        setDefaults: false,
    },
    'hoodi': {
        deployer: {
            // https://github.com/eth-clients/hoodi/blob/main/metadata/config.yaml
            genesisForkVersion: '0x10000910',
            depositAddress: '0x00000000219ab540356cBB839Cbe05303d7705Fa',
            rocketTokenRPLFixedSupply: null,
            secondsPerSlot: 12n,
            slotsPerHistoricalRoot: 8192n,
            beaconRootsHistoryBufferLength: 8191n,
            beaconRoots: '0x000F3df6D732807Ef1319fB7B8bB8522d0Beac02',
            forkSlots: [
                0n,             // Altair
                0n,             // Bellatrix
                0n,             // Capella
                0n,             // Deneb
                2048n * 32n,    // Electra
                50688n * 32n,   // Fulu
                18446744073709551615n, // Gloas (not configured)
            ]
        },
        deployStorageHelper: true,
        mintDRPL: true,
        setDefaults: true,
    },
    'plataberget': {
        chainId: 7091047534n,
        deployer: {
            // https://github.com/ethpandaops/glamsterdam-devnets/blob/master/network-configs/devnet-8/metadata/config.yaml
            genesisForkVersion: '0x10733183',
            depositAddress: '0x00000000219ab540356cBB839Cbe05303d7705Fa',
            fixedSupplyTokenAddress: null,
            secondsPerSlot: 12n,
            slotsPerHistoricalRoot: 8192n,
            beaconRootsHistoryBufferLength: 8191n,
            beaconRoots: '0x000F3df6D732807Ef1319fB7B8bB8522d0Beac02',
            forkSlots: [
                0n,             // Altair
                0n,             // Bellatrix
                0n,             // Capella
                0n,             // Deneb
                0n,             // Electra
                0n,             // Fulu
                1536n * 32n,    // Gloas
            ]
        },
        deployStorageHelper: true,
        mintDRPL: true,
        setDefaults: true,
    },
    'private': {
        deployer: {
        genesisForkVersion: process.env.GENESIS_FORK_VERSION,
        depositAddress: '0x00000000219ab540356cBB839Cbe05303d7705Fa',
        rocketTokenRPLFixedSupply: null,
        secondsPerSlot: 12n,
        slotsPerHistoricalRoot: 8192n,
        beaconRootsHistoryBufferLength: 8191n,
        beaconRoots: '0x000F3df6D732807Ef1319fB7B8bB8522d0Beac02',
        forkSlots: [
            0n, // Altair
            0n, // Bellatrix
            0n, // Capella
            0n, // Deneb
            0n, // Electra
            0n, // Fulu
            18446744073709551615n, // Gloas (not configured)
        ],
        },
        deployStorageHelper: true,
        mintDRPL: true,
        setDefaults: true,
    },
    'hardhat': {
        deployer: { logging: false },
        deployStorageHelper: false,
        mintDRPL: false,
        setDefaults: false,
    },
};

injectBNHelpers();

async function deploy() {
    const opts = chainOpts[chain];
    if (opts.chainId !== undefined) {
        const { chainId } = await ethers.provider.getNetwork();
        if (chainId !== opts.chainId) {
            throw new Error(`CHAIN=${chain} requires RPC chain ID ${opts.chainId}, got ${chainId}`);
        }
    }
    const [signer] = await ethers.getSigners();
    const deployer = new RocketPoolDeployer(signer, opts.deployer);

    // Add storageHelper to deployment plan
    if (opts.deployStorageHelper) {
        deployer.contractPlan['storageHelper'] = {
            constructorArgs: () => deployer.defaultConstructorArgs(),
            artifact: artifacts.require('StorageHelper'),
        };
    }

    if (minipoolFixtureArtifact) {
        const expectedChainId = BigInt(minipoolFixtureChainId);
        const { chainId } = await ethers.provider.getNetwork();
        if (chain === 'mainnet' || chainId === 1n || chainId !== expectedChainId) {
            throw new Error('Minipool fixture deployment requires the configured devnet chain ID');
        }
        const legacyDelegate = JSON.parse(fs.readFileSync(
            'test/harness/releases/v1.4/artifacts/RocketMinipoolDelegate.json', 'utf8',
        ));
        deployer.contractPlan['minipoolFixtureFactory'] = {
            constructorArgs: () => [...deployer.defaultConstructorArgs(), expectedChainId, legacyDelegate.bytecode],
            artifact: minipoolFixtureArtifact,
        };
    }

    // Bootstrap default parameters
    if (opts.setDefaults) {
        deployer.addStage('Set default parameters', 110, [
            async () => {
                await deployer.bootstrapProtocolDAOSetting('rocketDAOProtocolSettingsDeposit', 'deposit.enabled', true);
                await deployer.bootstrapProtocolDAOSetting('rocketDAOProtocolSettingsDeposit', 'deposit.assign.enabled', true);
                await deployer.bootstrapProtocolDAOSetting('rocketDAOProtocolSettingsDeposit', 'deposit.pool.maximum', '1000'.ether);
                await deployer.bootstrapProtocolDAOSetting('rocketDAOProtocolSettingsNode', 'node.registration.enabled', true);
                await deployer.bootstrapProtocolDAOSetting('rocketDAOProtocolSettingsNode', 'node.deposit.enabled', true);
                await deployer.bootstrapProtocolDAOSetting('rocketDAOProtocolSettingsNode', 'node.vacant.minipools.enabled', true);
                await deployer.bootstrapProtocolDAOSetting('rocketDAOProtocolSettingsMinipool', 'minipool.submit.withdrawable.enabled', true);
                await deployer.bootstrapProtocolDAOSetting('rocketDAOProtocolSettingsMinipool', 'minipool.bond.reduction.enabled', true);
                await deployer.bootstrapProtocolDAOSetting('rocketDAOProtocolSettingsNetwork', 'network.node.fee.minimum', '0.05'.ether);
                await deployer.bootstrapProtocolDAOSetting('rocketDAOProtocolSettingsNetwork', 'network.node.fee.target', '0.1'.ether);
                await deployer.bootstrapProtocolDAOSetting('rocketDAOProtocolSettingsNetwork', 'network.node.fee.maximum', '0.2'.ether);
                await deployer.bootstrapProtocolDAOSetting('rocketDAOProtocolSettingsNetwork', 'network.node.demand.range', '1000'.ether);
                await deployer.bootstrapProtocolDAOSetting('rocketDAOProtocolSettingsInflation', 'rpl.inflation.interval.start', Math.floor(new Date().getTime() / 1000) + (60 * 60 * 24 * 14));
                await deployer.bootstrapProtocolDAOClaimers('0.275'.ether, '0.025'.ether, '0.7'.ether);
            },
        ]);
    }

    // Mint the total DRPL supply to the deployer
    if (opts.mintDRPL) {
        deployer.addStage('Mint DRPL supply', 120, [
            async () => {
                const rocketTokenRPLFixedSupply = deployer.deployedContracts['rocketTokenRPLFixedSupply'].instance;
                const totalSupplyCap = await rocketTokenRPLFixedSupply.totalSupplyCap();
                deployer.log(`- Minting ${ethers.formatEther(totalSupplyCap)} DRPL to ${signer.address}`, 'white');
                await rocketTokenRPLFixedSupply.mint(signer.address, totalSupplyCap);
            },
        ]);
    }

    const balance = await ethers.provider.getBalance(signer.address);
    console.log(`Chain: ${chain}`);
    console.log(`Deployer: ${signer.address}`);
    console.log(`Deployer Balance: ${ethers.formatEther(balance)} ETH`);
    console.log('\n');

    // Perform deployment
    const contracts = await deployer.deploy();

    // Skip save and verify when deploying to hardhat
    if (chain === 'hardhat') {
        return;
    }

    // Compile deployment information for saving
    const deploymentData = {
        deployer: signer.address,
        chain: chain,
        verification: [],
        addresses: {},
        buildInfos: {},
    };

    // Compile set of build infos
    const buildInfoMap = {};
    for (const contract in contracts) {
        const artifact = contracts[contract].artifact;
        const buildInfo = await readBuildInfo(
            getHardhatRuntime().artifacts,
            `${artifact.sourceName}:${artifact.contractName}`,
        );
        deploymentData.buildInfos[buildInfo.id] = buildInfo;
        buildInfoMap[contract] = buildInfo.id;
    }

    // Compile list of information needed for verification
    for (const contract in contracts) {
        const artifact = contracts[contract].artifact;
        deploymentData.verification.push({
            sourceName: artifact.sourceName,
            contractName: artifact.contractName,
            address: contracts[contract].address,
            constructorArgs: contracts[contract].constructorArgs,
            buildInfoId: buildInfoMap[contract],
        });
        deploymentData.addresses[artifact.contractName] = contracts[contract].address;
    }

    // Save deployment data
    const deployFile = 'deployments' + path.sep + chain + '_' + (new Date().toISOString()) + '.json';
    if (!fs.existsSync('deployments')) {
        fs.mkdirSync('deployments');
    }
    const jsonDeploymentData = JSON.stringify(deploymentData, null, 2);
    fs.writeFileSync(deployFile, jsonDeploymentData, 'utf8');
    fs.writeFileSync('deployments' + path.sep + 'latest.json', jsonDeploymentData, 'utf8');

    console.log('Deployment data saved to `' + deployFile + '`');
    console.log();

    // Optionally start verification process
    if (verify) {
        // Verify all deployed contracts
        const verifierOpts = {
            chain: chain,
            preamble: preamble !== null ? fs.readFileSync(process.cwd() + path.sep + preamble, 'utf8') : '',
            apiKey: etherscanApiKey,
        };
        const verifier = new EtherscanVerifier(deploymentData.buildInfos, verifierOpts);
        const verificationResults = await verifier.verifyAll(deploymentData.verification);

        console.log();
        console.log('# Verification results')
        console.log();

        for (const contract in verificationResults) {
            const guid = verificationResults[contract];
            if (guid === null) {
                console.log(`  - ${contract}: Failed to submit`);
            } else {
                const status = await verifier.getVerificationStatus(verificationResults[contract]);
                console.log(`  - ${contract}: ${status.result}`);
            }
        }

        console.log();
    }

    console.log('# Deployment complete');
}

async function main() {
    await initialiseTestRuntime();
    try {
        await deploy();
    } finally {
        await disposeHardhatRuntime();
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
