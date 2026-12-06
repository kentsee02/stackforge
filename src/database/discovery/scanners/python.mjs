import { pythonSourceFiles } from '../../../workspace/repository/python-sources.mjs';
import {
  boundedPort,
  clean,
  connection,
  databaseName,
  engines,
  pathLabel,
  projectText,
  sqlalchemyScheme,
  validHost
} from '../shared.mjs';

export function sqlAlchemyMysqlFields(text) {
  if (!/^load_dotenv\(\s*\)[ \t]*$/m.test(text)) return;
  const urls = [
    ...text.matchAll(
      /mysql\+[a-z][a-z0-9_]*:\/\/\{([A-Za-z_]\w*)\}:\{([A-Za-z_]\w*)\}(?:['"]\s*f['"])?@\{([A-Za-z_]\w*)\}:\{([A-Za-z_]\w*)\}\/\{([A-Za-z_]\w*)\}/gi
    )
  ];
  if (urls.length !== 1) return;
  const names = urls[0].slice(1);
  const usesGetenv = /^from[ \t]+os[ \t]+import[ \t]+(?:[^\r\n]*,\s*)?getenv\b/m.test(text);
  const values = names.map(name => {
    const call = usesGetenv ? '(?:os\\.getenv|os\\.environ\\.get|getenv)' : '(?:os\\.getenv|os\\.environ\\.get)';
    const definitions = [
      ...text.matchAll(
        new RegExp(
          '^' + name + '[ \\t]*=[ \\t]*' + call + '\\([ \\t]*([\'"])([A-Z_][A-Z0-9_]{0,127})\\1[ \\t]*\\)[ \\t]*$',
          'gm'
        )
      )
    ];
    return definitions.length === 1 && definitions[0][2];
  });
  if (values.every(Boolean) && new Set(values).size === values.length) {
    const [user, password, host, port, name] = values;
    return { host, port, name, user, password };
  }
}

export async function scanPythonDatabases({
  folder,
  directory,
  files,
  env,
  add,
  includeConnections,
  setConnection,
  sqlalchemySources
}) {
  const pythonMetadata = await Promise.all(
    ['pyproject.toml', 'requirements.txt']
      .filter(name => files.includes(name))
      .map(name => projectText(folder, name))
  );
  const packages = pythonMetadata.some(text => /\bsqlalchemy\b/i.test(text));
  const pythonFiles = packages
    ? await pythonSourceFiles(folder, true)
    : files.filter(name => /^[A-Za-z_]\w*\.py$/.test(name)).slice(0, 64);
  for (const file of new Set(['database.py', 'app/database.py', 'src/database.py', ...(pythonFiles ?? [])])) {
    const source = pathLabel(directory, file);
    if (sqlalchemySources.has(source)) continue;
    const text = await projectText(folder, file);
    const sqliteUrls = [...text.matchAll(/^(?:[A-Za-z_]\w*)\s*=\s*(['"])(sqlite:\/\/\/[^'"\r\n]+)\1\s*$/gm)].slice(
      0,
      8
    );
    for (const [index, match] of sqliteUrls.entries())
      add(directory, file, `sqlite-url-${index + 1}`, connection(match[2]));
    if (
      !/^(?:from\s+sqlalchemy(?:\.ext\.asyncio)?\s+import\b|import\s+sqlalchemy\b)/m.test(text) ||
      !/\bcreate_(?:async_)?engine\s*\(/.test(text)
    )
      continue;
    const dialects = new Set(
      [...text.matchAll(/['"]((?:postgres(?:ql)?|mysql)\+[a-z][a-z0-9_]*):\/\//gi)].map(
        match => engines[sqlalchemyScheme.exec(match[1])?.[1]?.toLowerCase()]
      )
    );
    const connectionFields = dialects.size === 1 && dialects.has('mysql') && sqlAlchemyMysqlFields(text);
    for (const engine of dialects) {
      const settings = env.get('.env');
      const fields =
        connectionFields &&
        Object.fromEntries(Object.entries(connectionFields).map(([role, key]) => [role, clean(settings[key])]));
      const credentials =
        fields &&
        Object.values(fields).every(Boolean) &&
        validHost(fields.host) &&
        boundedPort(fields.port) &&
        databaseName.test(fields.name);
      const target = credentials && (fields.host.includes(':') ? '[' + fields.host + ']' : fields.host);
      const value =
        credentials &&
        `mysql://${encodeURIComponent(fields.user)}:${encodeURIComponent(fields.password)}@${target}:${fields.port}/${encodeURIComponent(fields.name)}`;
      const detected = value && connection(value, engine);
      const id = add(directory, file, engine, {
        engine,
        orm: 'SQLAlchemy',
        status: 'declared',
        ...detected,
        ...(connectionFields && { connectionFields })
      });
      if (includeConnections && id && detected?.status === 'configured') setConnection(id, { value });
    }
    sqlalchemySources.add(source);
  }
}
