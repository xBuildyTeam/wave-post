// dApp build: the standalone and dev hosts aren't part of the minted app.
export const isTauri = (): boolean => false;
export const createTauriHost = (): never => { throw new Error("not in the dApp"); };
export const createWebHost = (): never => { throw new Error("not in the dApp"); };
