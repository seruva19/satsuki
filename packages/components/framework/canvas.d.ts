export function createSatsukiAmbientCanvas(target: any, options?: {}): {
    canvas: HTMLCanvasElement;
    setPalette(name: any): void;
    pause(): void;
    resume(): void;
    destroy(): void;
};
export namespace SATSUKI_PALETTES {
    namespace meadow {
        let bg: string;
        let pigments: {
            r: number;
            g: number;
            b: number;
            a: number;
            radiusRatio: number;
        }[];
    }
    namespace dawn {
        let bg_1: string;
        export { bg_1 as bg };
        let pigments_1: {
            r: number;
            g: number;
            b: number;
            a: number;
            radiusRatio: number;
        }[];
        export { pigments_1 as pigments };
    }
    namespace twilight {
        let bg_2: string;
        export { bg_2 as bg };
        let pigments_2: {
            r: number;
            g: number;
            b: number;
            a: number;
            radiusRatio: number;
        }[];
        export { pigments_2 as pigments };
    }
}
