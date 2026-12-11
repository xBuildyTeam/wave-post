// dApp build: proof of work is mined by Wave when it signs (nostr.sign(event, pow)).
export const minePow = (): never => { throw new Error("Wave mines proof of work in the dApp"); };
