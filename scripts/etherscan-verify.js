const fs = require('fs');
const path = require('path');
const { setTimeout: delay } = require('node:timers/promises');
const { EtherscanVerifier, chainIdMap } = require('../test/_helpers/verify');

function verificationOptions(chain) {
    if (!Object.hasOwn(chainIdMap, chain)) {
        throw new Error(`Unsupported Etherscan chain: ${chain}`);
    }
    if (!process.env.ETHERSCAN_API_KEY) {
        throw new Error('Set ETHERSCAN_API_KEY in the environment or .env');
    }
    return {
        chain,
        apiKey: process.env.ETHERSCAN_API_KEY,
    };
}

async function verifyDeployment(deployment, options = verificationOptions(deployment.chain)) {
    if (!deployment.buildInfos || !Array.isArray(deployment.verification) || !deployment.verification.length) {
        throw new Error('Missing deployment verification data');
    }
    // v1.4.1 embeds the source metadata hash. A legacy preamble changes its bytecode.
    const isUpgrade141 = deployment.verification.some(entry => entry.contractName === 'RocketUpgradeOneDotFourDotOne');
    const preamble = !isUpgrade141 && process.env.PREAMBLE ? fs.readFileSync(process.env.PREAMBLE, 'utf8') : '';
    const verifier = new EtherscanVerifier(deployment.buildInfos, { ...options, preamble });
    const results = await verifier.verifyAll(deployment.verification);
    const failed = [];
    for (const [name, guid] of Object.entries(results)) {
        if (guid === undefined) {
            console.log(`${name}: Already verified`);
        } else if (!guid) {
            failed.push(name);
        } else {
            const deadline = Date.now() + 5 * 60_000;
            let status;
            do {
                await delay(3000);
                status = await verifier.getVerificationStatus(guid);
            } while (/pending in queue/i.test(status.result) && Date.now() < deadline);
            console.log(`${name}: ${status.result} (GUID ${guid})`);
            if (status.status !== '1') failed.push(name);
        }
    }
    if (failed.length) throw new Error(`Verification incomplete for ${failed.join(', ')}`);
}

async function main() {
    require('dotenv').config();
    if (process.argv.length > 3) throw new Error('Usage: npm run verify -- [deployment.json]');
    const file = process.argv[2] || path.join('deployments', (process.env.DEPLOYMENT || 'latest') + '.json');
    const deployment = JSON.parse(fs.readFileSync(file, 'utf8'));
    console.log(`Verifying ${file} on ${deployment.chain}`);
    await verifyDeployment(deployment);
}

if (require.main === module) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = { verificationOptions, verifyDeployment };
