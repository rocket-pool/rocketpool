const fs = require('fs');
const path = require('path');
const { artifacts, ethers } = require('hardhat');
const { compressABI } = require('../test/_utils/contract');
const { verificationOptions, verifyDeployment } = require('./etherscan-verify');
const chains = require('./upgrade-beacon-chains');

const networks = { 1: 'mainnet', 560048: 'hoodi' };
const mainnetStorage = '0x1d8f8f00cfa6758d7bE78336684788Fb0ee0Fa46';

async function main() {
    const chain = process.env.CHAIN;
    if (!Object.hasOwn(chains, chain)) {
        throw new Error('Set CHAIN to one of ' + Object.keys(chains).join(', '));
    }
    const { chainId } = await ethers.provider.getNetwork();
    if (chain !== (networks[chainId] || 'private')) {
        throw new Error(`CHAIN=${chain} does not match RPC chain ID ${chainId}`);
    }
    const storageAddress = ethers.getAddress(process.env.ROCKET_STORAGE || (chain === 'mainnet' ? mainnetStorage : null));
    if (chain === 'mainnet') {
        if (storageAddress !== mainnetStorage) throw new Error('Incorrect mainnet RocketStorage address');
        if (process.env.BOOTSTRAP === 'true' || process.env.EXECUTE === 'true') {
            throw new Error('Mainnet requires oDAO registration and guardian execution');
        }
    }
    const storage = await ethers.getContractAt('RocketStorage', storageAddress);
    for (const name of ['rocketTokenRPL', 'rocketVault']) {
        const key = ethers.id('contract.address' + name);
        if (await storage['getAddress(bytes32)'](key) === ethers.ZeroAddress) {
            throw new Error(`RocketStorage is missing ${name} required by RocketNodeStaking`);
        }
    }
    const options = process.env.VERIFY === 'true' ? verificationOptions(chain) : null;
    const { slotsPerHistoricalRoot, forkSlots, beaconRoots } = chains[chain];
    const [signer] = await ethers.getSigners();
    if (chain === 'mainnet' && signer.address === '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266') {
        throw new Error('Configure a mainnet signer instead of the default Hardhat account');
    }
    console.log(`Deploying v1.4.1 on ${chain} from ${signer.address} using RocketStorage ${storageAddress}`);

    const deployment = { deployer: signer.address, chain, verification: [], addresses: {}, buildInfos: {} };
    const builds = {};
    for (const name of ['BeaconStateVerifier', 'RocketMegapoolManager', 'RocketNodeStaking', 'RocketUpgradeOneDotFourDotOne']) {
        const artifact = await artifacts.readArtifact(name);
        const buildInfo = await artifacts.getBuildInfo(`${artifact.sourceName}:${name}`);
        if (!buildInfo) throw new Error(`Missing build info for ${name}`);
        const { viaIR, optimizer } = buildInfo.input.settings;
        if (chain === 'mainnet' && (buildInfo.solcVersion !== '0.8.30' || !viaIR || !optimizer?.enabled || optimizer.runs !== 15000)) {
            throw new Error(`Recompile ${name} with hardhat-deploy.config.js`);
        }
        deployment.buildInfos[buildInfo.id] = buildInfo;
        builds[name] = { artifact, buildInfoId: buildInfo.id };
    }

    async function deploy(name, args) {
        const { artifact, buildInfoId } = builds[name];
        const factory = await ethers.getContractFactory(name, signer);
        const contract = await factory.deploy(...args);
        console.log(`${name}: ${contract.target} @ ${contract.deploymentTransaction().hash}`);
        await contract.waitForDeployment();

        deployment.addresses[name] = contract.target;
        deployment.verification.push({
            sourceName: artifact.sourceName,
            contractName: name,
            address: contract.target,
            constructorArgs: factory.interface.encodeDeploy(args),
            buildInfoId,
        });
        return { contract, abi: compressABI(artifact.abi) };
    }

    const verifier = await deploy('BeaconStateVerifier', [storageAddress, slotsPerHistoricalRoot, forkSlots, beaconRoots]);
    const manager = await deploy('RocketMegapoolManager', [storageAddress]);
    const staking = await deploy('RocketNodeStaking', [storageAddress]);
    const upgrade = await deploy('RocketUpgradeOneDotFourDotOne', [
        storageAddress,
        verifier.contract.target, verifier.abi,
        manager.contract.target, manager.abi,
        staking.contract.target, staking.abi,
    ]);

    const deployFile = path.join('deployments', `${chain}_${new Date().toISOString()}.json`);
    fs.mkdirSync('deployments', { recursive: true });
    const json = JSON.stringify(deployment, null, 2);
    fs.writeFileSync(deployFile, json);
    fs.writeFileSync(path.join('deployments', 'latest.json'), json);
    console.log(`Deployment data saved to ${deployFile}`);

    if (options) {
        await verifyDeployment(deployment, options);
    }
    if (process.env.BOOTSTRAP === 'true') {
        const upgradeKey = ethers.solidityPackedKeccak256(['string', 'string'], ['contract.address', 'rocketDAONodeTrustedUpgrade']);
        const daoAddress = await storage['getAddress(bytes32)'](upgradeKey);
        const dao = await ethers.getContractAt('RocketDAONodeTrustedUpgrade', daoAddress, signer);
        const tx = await dao.bootstrapUpgrade('addContract', 'rocketUpgradeOneDotFourDotOne', upgrade.abi, upgrade.contract.target);
        await tx.wait();
        console.log('Bootstrapped v1.4.1 upgrade');

        if (process.env.EXECUTE === 'true') {
            await (await upgrade.contract.execute()).wait();
            console.log('Executed v1.4.1 upgrade');
        }
    }
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
