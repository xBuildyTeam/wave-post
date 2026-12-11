// dApp build: no passphrase files; Wave keeps keys in the system keychain.
export const encrypt = (): string => { throw new Error("backups are made by Wave in the dApp"); };
export const decrypt = (): Uint8Array => { throw new Error("imports are made by Wave in the dApp"); };
