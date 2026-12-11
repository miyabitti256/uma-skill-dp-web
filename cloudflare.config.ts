export default {
  worker: {
    name: 'uma-skill-simulator',
    compatibilityDate: '2026-11-15',
    workersDev: false,
    assets: {
      basePath: '/umamusume/skill-simulator',
      htmlHandling: 'force-trailing-slash',
    },
    triggers: [
      {
        type: 'fetch',
        pattern: 'tools.miyabitti.com/umamusume/skill-simulator*',
        zone: 'miyabitti.com',
      },
    ],
  },
};
