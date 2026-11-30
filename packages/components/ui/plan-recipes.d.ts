export function legacyPlanContext(context?: {}): {
    recipes: Readonly<{
        version: "satsuki-plan-recipes/2";
        defaultLayout: "card";
        layouts: {
            card: {
                rootType: string;
                titleChild: {
                    type: string;
                    property: string;
                };
            };
            column: {
                rootType: string;
                titleChild: {
                    type: string;
                    property: string;
                };
            };
            row: {
                rootType: string;
                titleChild: {
                    type: string;
                    property: string;
                };
            };
            grid: {
                rootType: string;
                titleChild: {
                    type: string;
                    property: string;
                };
                columnsProperty: string;
                defaultColumns: number;
            };
            dashboard: {
                rootType: string;
                titleChild: {
                    type: string;
                    property: string;
                };
            };
            split: {
                rootType: string;
                titleChild: {
                    type: string;
                    property: string;
                };
                output: {
                    variant: string;
                };
                arity: number;
                ratioProperty: string;
                legacyItemFields: string[];
            };
        };
        types: {
            [k: string]: {
                astType: string;
                properties: string[];
            };
        };
        legacyAdapter: {
            typeAliases: {
                buttons: string;
                btn: string;
                btns: string;
                sliders: string;
                toggles: string;
                switch: string;
                switches: string;
                inputs: string;
                metrics: string;
                cards: string;
                columns: string;
                rows: string;
                grids: string;
                headings: string;
                header: string;
                paragraph: string;
                badges: string;
                tables: string;
                lists: string;
                charts: string;
                graph: string;
                graphs: string;
                timelines: string;
                accordions: string;
                avatars: string;
                dividers: string;
                codes: string;
                snippet: string;
                snippets: string;
                progresses: string;
                progressbar: string;
                callouts: string;
                selects: string;
                dropdown: string;
            };
            fieldAliases: {
                children: string;
                count: string;
            };
            editAliases: {
                add: {
                    to: {
                        field: string;
                    };
                    item: {
                        field: string;
                        wrap: string;
                    };
                };
            };
        };
        colorTokens: {
            red: {
                variant: string;
                tone: string;
            };
            danger: {
                variant: string;
                tone: string;
            };
            critical: {
                variant: string;
                tone: string;
            };
            green: {
                tone: string;
            };
            success: {
                tone: string;
            };
            blue: {
                variant: string;
            };
            primary: {
                variant: string;
            };
        };
    }>;
    format: string;
};
export const defaultPlanRecipes: Readonly<{
    version: "satsuki-plan-recipes/2";
    defaultLayout: "card";
    layouts: {
        card: {
            rootType: string;
            titleChild: {
                type: string;
                property: string;
            };
        };
        column: {
            rootType: string;
            titleChild: {
                type: string;
                property: string;
            };
        };
        row: {
            rootType: string;
            titleChild: {
                type: string;
                property: string;
            };
        };
        grid: {
            rootType: string;
            titleChild: {
                type: string;
                property: string;
            };
            columnsProperty: string;
            defaultColumns: number;
        };
        dashboard: {
            rootType: string;
            titleChild: {
                type: string;
                property: string;
            };
        };
        split: {
            rootType: string;
            titleChild: {
                type: string;
                property: string;
            };
            output: {
                variant: string;
            };
            arity: number;
            ratioProperty: string;
            legacyItemFields: string[];
        };
    };
    types: {
        [k: string]: {
            astType: string;
            properties: string[];
        };
    };
    legacyAdapter: {
        typeAliases: {
            buttons: string;
            btn: string;
            btns: string;
            sliders: string;
            toggles: string;
            switch: string;
            switches: string;
            inputs: string;
            metrics: string;
            cards: string;
            columns: string;
            rows: string;
            grids: string;
            headings: string;
            header: string;
            paragraph: string;
            badges: string;
            tables: string;
            lists: string;
            charts: string;
            graph: string;
            graphs: string;
            timelines: string;
            accordions: string;
            avatars: string;
            dividers: string;
            codes: string;
            snippet: string;
            snippets: string;
            progresses: string;
            progressbar: string;
            callouts: string;
            selects: string;
            dropdown: string;
        };
        fieldAliases: {
            children: string;
            count: string;
        };
        editAliases: {
            add: {
                to: {
                    field: string;
                };
                item: {
                    field: string;
                    wrap: string;
                };
            };
        };
    };
    colorTokens: {
        red: {
            variant: string;
            tone: string;
        };
        danger: {
            variant: string;
            tone: string;
        };
        critical: {
            variant: string;
            tone: string;
        };
        green: {
            tone: string;
        };
        success: {
            tone: string;
        };
        blue: {
            variant: string;
        };
        primary: {
            variant: string;
        };
    };
}>;
