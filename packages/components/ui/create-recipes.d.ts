export const defaultCreateRecipes: Readonly<{
    version: "satsuki-create-recipes/1";
    recipes: {
        'focus-preserve/1': {
            params: {
                path: {
                    type: string;
                    required: boolean;
                };
                focus: {
                    type: string;
                    required: boolean;
                };
                label: {
                    type: string;
                    maxLength: number;
                };
                literal: {
                    type: string;
                    maxLength: number;
                };
            };
            composition: {
                rootLayout: string;
                pathParam: string;
                bodyParam: string;
                pathRules: {
                    accordion: {
                        requiredParam: string;
                        properties: {
                            title: {
                                $param: string;
                            };
                            open: boolean;
                        };
                    };
                };
                suffix: {
                    type: string;
                    id: string;
                    items: ({
                        type: string;
                        id: string;
                        label: string;
                        bind: string;
                        action?: undefined;
                    } | {
                        type: string;
                        id: string;
                        label: string;
                        action: string;
                        bind?: undefined;
                    })[];
                }[];
                optionalBefore: {
                    param: string;
                    parentId: string;
                    beforeId: string;
                    node: {
                        type: string;
                        id: string;
                        text: {
                            $param: string;
                        };
                    };
                };
            };
        };
        'search-results': {
            params: {
                title: {
                    type: string;
                    required: boolean;
                    maxLength: number;
                };
                query: {
                    type: string;
                    required: boolean;
                    maxLength: number;
                };
                results: {
                    type: string;
                    required: boolean;
                    maxLength: number;
                };
                action: {
                    type: string;
                    required: boolean;
                    maxLength: number;
                };
            };
            plan: {
                op: string;
                layout: string;
                items: ({
                    type: string;
                    id: string;
                    text: {
                        $param: string;
                    };
                    label?: undefined;
                    bind?: undefined;
                    action?: undefined;
                } | {
                    type: string;
                    id: string;
                    label: string;
                    bind: {
                        $param: string;
                    };
                    text?: undefined;
                    action?: undefined;
                } | {
                    type: string;
                    id: string;
                    label: string;
                    action: {
                        $param: string;
                    };
                    text?: undefined;
                    bind?: undefined;
                } | {
                    type: string;
                    id: string;
                    bind: {
                        $param: string;
                    };
                    text?: undefined;
                    label?: undefined;
                    action?: undefined;
                })[];
            };
        };
    };
}>;
