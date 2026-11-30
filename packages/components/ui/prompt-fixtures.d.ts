export const defaultPromptExamples: readonly (Readonly<{
    user: {
        request: string;
        data: {};
        actions: any[];
        state: {};
    };
    assistant: {
        version: string;
        root: {
            id: string;
            type: string;
            children: {
                id: string;
                type: string;
                text: string;
            }[];
        };
    };
}> | Readonly<{
    user: {
        request: string;
        data: {
            tasks: string[];
        };
        actions: any[];
        state: {
            focus: string;
        };
    };
    assistant: {
        version: string;
        root: {
            id: string;
            type: string;
            children: ({
                id: string;
                type: string;
                bind: string;
                label?: undefined;
            } | {
                id: string;
                type: string;
                label: string;
                bind: string;
            })[];
        };
    };
}>)[];
export const defaultPromptKit: Readonly<{
    catalogId: "satsuki-default-ui";
    examples: Readonly<{
        'satsuki-ast/1': readonly (Readonly<{
            user: {
                request: string;
                data: {};
                actions: any[];
                state: {};
            };
            assistant: {
                version: string;
                root: {
                    id: string;
                    type: string;
                    children: {
                        id: string;
                        type: string;
                        text: string;
                    }[];
                };
            };
        }> | Readonly<{
            user: {
                request: string;
                data: {
                    tasks: string[];
                };
                actions: any[];
                state: {
                    focus: string;
                };
            };
            assistant: {
                version: string;
                root: {
                    id: string;
                    type: string;
                    children: ({
                        id: string;
                        type: string;
                        bind: string;
                        label?: undefined;
                    } | {
                        id: string;
                        type: string;
                        label: string;
                        bind: string;
                    })[];
                };
            };
        }>)[];
    }>;
}>;
