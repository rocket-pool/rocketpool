const axios = require('axios');
const querystring = require('node:querystring');

const defaultOpts = {
    license: 5,
    apiKey: null,
    chain: 'mainnet',
    preamble: '',
};

const endpoint = 'https://api.etherscan.io/v2/api'

const chainIdMap = {
    'mainnet': '1',
    'hoodi': '560048',
};

class EtherscanVerifier {
    constructor(buildInfos, opts = {}) {
        this.buildInfos = buildInfos;
        this.opts = { ...defaultOpts, ...opts };
    }

    log(string = '\n', color = 'gray') {

        let colorCodes = {
            'white': 0,
            'gray': 37,
            'red': 31,
            'blue': 34,
            'green': 32,
        };

        console.log('\x1b[%sm%s\x1b[0m', colorCodes[color], string);
    }

    async verifyAll(contracts) {
        const results = {};

        this.log('# Verifying contracts', 'blue')

        for (const contract of contracts) {
            results[contract.contractName] = await this.verify(contract.buildInfoId, contract.sourceName, contract.contractName, contract.address, contract.constructorArgs);
            // Avoid Etherscans 3/s rate limit
            await new Promise(resolve => setTimeout(resolve, 500));
        }

        return results;
    }

    async verify(buildInfoId, sourceName, contractName, address, constructorArgs) {
        this.log(`  - Attempting to verify ${contractName} @ ${address}`, 'white');

        // Slice of 0x if supplied
        if (constructorArgs.startsWith('0x')) {
            constructorArgs = constructorArgs.substr(2);
        }

        const buildInfo = this.buildInfos[buildInfoId];

        if (buildInfo === undefined) {
            this.log(`    - Failed to find relevant build info`, 'red');
            return null;
        }

        const input = this.getStandardJsonInput(buildInfoId, contractName, sourceName);
        return this.submitVerification(input, sourceName + ':' + contractName, address, buildInfo.solcLongVersion, constructorArgs);
    }

    getStandardJsonInput(buildInfoId, contractName, sourceName) {
        const buildInfo = this.buildInfos[buildInfoId];
        if (!buildInfo) return null;

        // Solidity metadata lists the complete dependency set, including multiline imports.
        const metadata = buildInfo.output?.contracts?.[sourceName]?.[contractName]?.metadata;
        const files = Object.keys(metadata ? JSON.parse(metadata).sources : buildInfo.input.sources);
        const sources = {};
        for (const file of files) {
            const source = buildInfo.input.sources[file];
            if (!source) throw new Error(`Missing source ${file} for ${contractName}`);
            const preamble = file.startsWith('contracts/') ? this.opts.preamble : '';
            sources[file] = { content: preamble + source.content };
        }
        return { ...buildInfo.input, sources };
    }

    async getVerificationStatus(guid) {
        const result = await axios.get(`${endpoint}?chainid=${chainIdMap[this.opts.chain]}&module=contract&action=checkverifystatus&apikey=${this.opts.apiKey}&guid=${guid}`);
        return result.data;
    }

    async isVerified(address) {
        const result = await axios.get(`${endpoint}?chainid=${chainIdMap[this.opts.chain]}&module=contract&action=getabi&apikey=${this.opts.apiKey}&address=${address}`);
        if (result.data.status === '1') return true;
        if (/not verified/i.test(result.data.result)) return false;
        throw new Error(`Etherscan ABI lookup failed: ${result.data.result}`);
    }

    async submitVerification(inputJSON, contractName, address, compilerVersion, constructorArgs) {
        // Check if it's already verified
        if (await this.isVerified(address)) {
            this.log(`    - Already verified`, 'green');
            return;
        }

        this.log(`    - Submitting to Etherscan`);

        const payload = {
            module: 'contract',
            action: 'verifysourcecode',
            contractaddress: address,
            sourceCode: JSON.stringify(inputJSON),
            codeformat: 'solidity-standard-json-input',
            contractname: contractName,
            compilerversion: 'v' + compilerVersion,
            constructorArguments: constructorArgs,
            licenseType: this.opts.license,
        };

        // Submit to API
        const formData = querystring.stringify(payload);
        const result = await axios.post(endpoint, formData, {
            params: { chainid: chainIdMap[this.opts.chain], apikey: this.opts.apiKey },
        });

        // Check result
        if (result.data.status !== '1') {
            this.log(`    - Failed to submit`, 'red');
            console.error(result.data);
            return null;
        } else {
            this.log(`    - GUID:  ${result.data.result}`);
            return result.data.result;
        }
    }
}

module.exports = { EtherscanVerifier, chainIdMap };
