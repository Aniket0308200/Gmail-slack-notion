// Load .env.local so GROQ_API_KEY and other secrets are available in tests
const { config: dotenvConfig } = require('dotenv')
dotenvConfig({ path: '.env.local' })

/** @type {import('jest').Config} */
const config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/__tests__'],
  transform: {
    '^.+\\.tsx?$': [
      'ts-jest',
      {
        tsconfig: {
          module: 'CommonJS',
          moduleResolution: 'node',
          esModuleInterop: true,
          allowSyntheticDefaultImports: true,
          strict: false,
          target: 'ES2017',
          allowJs: true,
          skipLibCheck: true,
        },
        diagnostics: {
          ignoreCodes: [1343, 2614, 2580, 2307],
        },
      },
    ],
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
  },
  testTimeout: 30000,
  verbose: true,
  testMatch: ['**/__tests__/**/*.test.ts'],
}

module.exports = config
