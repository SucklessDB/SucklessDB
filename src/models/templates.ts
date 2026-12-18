import type { DatabaseType } from '@tauri-bindings';

export type TemplateKind = 'view' | 'function' | 'procedure' | 'trigger';

/** Something to start from, so nobody has to remember the syntax. */
export function template(kind: TemplateKind, dialect: DatabaseType): string {
    return TEMPLATES[dialect][kind];
}

const VIEW = 'create view new_view as\nselect *\nfrom table_name;';

const TEMPLATES: Record<DatabaseType, Record<TemplateKind, string>> = {
    PostgreSQL: {
        view: VIEW,
        function:
            'create function new_function(value integer) returns integer\nlanguage plpgsql as $$\nbegin\n    return value;\nend\n$$;',
        procedure:
            "create procedure new_procedure(value integer)\nlanguage plpgsql as $$\nbegin\n    raise notice '%', value;\nend\n$$;",
        trigger:
            'create trigger new_trigger\nbefore update on table_name\nfor each row execute function function_name();',
    },
    MySQL: {
        view: VIEW,
        function: 'create function new_function(value int) returns int deterministic\nbegin\n    return value;\nend;',
        procedure: 'create procedure new_procedure(in value int)\nbegin\n    select value;\nend;',
        trigger:
            'create trigger new_trigger\nbefore update on table_name\nfor each row\nbegin\n    set new.column_name = old.column_name;\nend;',
    },
};
