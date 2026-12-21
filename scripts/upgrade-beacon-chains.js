module.exports = {
    'hoodi': {
        slotsPerHistoricalRoot: 8192n,
        beaconRoots: '0x000F3df6D732807Ef1319fB7B8bB8522d0Beac02',
        forkSlots: [
            0n,             // Altair
            0n,             // Bellatrix
            0n,             // Capella
            0n,             // Deneb
            2048n * 32n,    // Electra
            50688n * 32n,   // Fulu
            143616n * 32n,  // Gloas
        ],
    },
    'mainnet': {
        slotsPerHistoricalRoot: 8192n,
        beaconRoots: '0x000F3df6D732807Ef1319fB7B8bB8522d0Beac02',
        forkSlots: [
            74240n * 32n,   // Altair
            144896n * 32n,  // Bellatrix
            194048n * 32n,  // Capella
            269568n * 32n,  // Deneb
            364032n * 32n,  // Electra
            411392n * 32n,  // Fulu
            505600n * 32n,  // Gloas
        ],
    },
    'private': {
        slotsPerHistoricalRoot: 8192n,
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
};
