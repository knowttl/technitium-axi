declare module '*dist/catalogue.js' {
  export const inventory: typeof import('../src/catalogue.ts').inventory;
}
declare module '*dist/read-contracts.js' {
  export const readContracts: typeof import('../src/read-contracts.ts').readContracts;
  export const secretReads: typeof import('../src/read-contracts.ts').secretReads;
}
declare module '*dist/private-file.js' {
  export const PrivateFiles: typeof import('../src/private-file.ts').PrivateFiles;
}
declare module '*dist/vendor.js' {
  export const Redactor: typeof import('../src/vendor.ts').Redactor;
  export const checkStatus: typeof import('../src/vendor.ts').checkStatus;
  export const cut: typeof import('../src/vendor.ts').cut;
}
declare module '*dist/configuration.js' {
  export const settingSecrets: typeof import('../src/configuration.ts').settingSecrets;
}
declare module '*dist/reads.js' {
  export const readOperation: typeof import('../src/reads.ts').readOperation;
}
