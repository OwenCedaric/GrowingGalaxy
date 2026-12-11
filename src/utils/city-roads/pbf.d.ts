export default class Pbf {
    pos: number;
    type: number;
    length: number;
    constructor(buf?: ArrayBuffer | ArrayBufferView | number);
    readFields<T>(readField: (tag: number, obj: T, pbf: Pbf) => void, result: T, end?: number): T;
    readVarint(isSigned?: boolean): number;
    readString(): string;
    readFloat(): number;
    readPackedVarint(arr?: number[], isSigned?: boolean): number[];
    writeVarintField(tag: number, val: number): void;
    writeStringField(tag: number, val: string): void;
    writeFloatField(tag: number, val: number): void;
    writePackedVarint(tag: number, arr: number[]): void;
    writeMessage<T>(tag: number, fn: (obj: T, pbf: Pbf) => void, obj: T): void;
    finish(): Uint8Array;
}
