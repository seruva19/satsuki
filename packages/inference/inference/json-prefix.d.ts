/**
 * Classify text as a prefix of exactly one JSON object.
 *
 * `valid` means that appending characters could still produce a valid root
 * object. `complete` means the text already contains one complete object and
 * only optional trailing JSON whitespace. No input is repaired or fabricated.
 */
export function isJsonObjectPrefix(text: any, { maxDepth }?: {
    maxDepth?: number;
}): {
    valid: boolean;
    complete: boolean;
};
/**
 * Streaming pushdown automaton for incremental JSON validation.
 * Allows O(1) character-by-character or chunk-by-chunk prefix checking
 * without re-parsing previously verified characters.
 */
export class IncrementalJsonParser {
    constructor(maxDepth?: number);
    maxDepth: number;
    stack: any[];
    started: boolean;
    complete: boolean;
    token: {
        type: string;
        role: string;
        escape: boolean;
        unicode: number;
        target?: undefined;
        index?: undefined;
        state?: undefined;
    } | {
        type: string;
        target: string;
        index: number;
        role?: undefined;
        escape?: undefined;
        unicode?: undefined;
        state?: undefined;
    } | {
        type: string;
        state: string;
        role?: undefined;
        escape?: undefined;
        unicode?: undefined;
        target?: undefined;
        index?: undefined;
    } | {
        type: string;
        state: string;
        role?: undefined;
        escape?: undefined;
        unicode?: undefined;
        target?: undefined;
        index?: undefined;
    } | {
        type: string;
        state: string;
        role?: undefined;
        escape?: undefined;
        unicode?: undefined;
        target?: undefined;
        index?: undefined;
    } | {
        type: string;
        role: string;
        escape: boolean;
        unicode: number;
        target?: undefined;
        index?: undefined;
        state?: undefined;
    } | {
        type: string;
        role: string;
        escape: boolean;
        unicode: number;
        target?: undefined;
        index?: undefined;
        state?: undefined;
    };
    valid: boolean;
    clone(): IncrementalJsonParser;
    feedChar(char: any): any;
    feed(str: any): boolean;
}
