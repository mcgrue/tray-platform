/** @type {import('ts-jest/dist/types').InitialOptionsTsJest} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: '<rootDir>/dev-infrastructure/jest-environment.cjs',
  globals: {
    'ts-jest': { tsconfig: { esModuleInterop: true, resolveJsonModule: true } },
  },
};
