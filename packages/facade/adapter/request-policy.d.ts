export function checkUIRequest(request: any): {
    allowed: boolean;
    reason: string;
    refusalMessage: string;
} | {
    allowed: boolean;
    reason?: undefined;
    refusalMessage?: undefined;
};
