/** Domain-neutral request validation. Product policies belong to adapters. */
export function checkPreflight(request: any): {
    allowed: boolean;
    reason: string;
    refusalMessage: string;
} | {
    allowed: boolean;
    reason?: undefined;
    refusalMessage?: undefined;
};
