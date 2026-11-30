export interface HashReadableStreamOptions {
    readonly signal?: AbortSignal; readonly expectedBytes?: number; readonly maxBytes?: number;
    readonly onChunk?: (chunk: Uint8Array, cumulativeBytes: number) => void;
}
export interface Sha256StreamReceipt { readonly size: number; readonly sha256: string; }
export function hashReadableStream(stream: ReadableStream<Uint8Array>, options?: HashReadableStreamOptions): Promise<Readonly<Sha256StreamReceipt>>;
export class StreamingSha256 {
    update(input: ArrayBuffer | ArrayBufferView): this;
    digestHex(): string;
    private __state;
}

