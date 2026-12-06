// Portable presets deliberately exclude paths, project names, commit identities
// and remote publication: applying a template never opts into sharing code.
export function normalizeTemplate(input, catalog) {
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.name !== 'string' ||
    !input.name.trim() ||
    input.name.length > 40
  )
    throw new Error('Template names must contain 1–40 characters.');
  const config = input.config;
  if (!config || typeof config !== 'object') throw new Error('The template is missing its configuration.');
  const output = {};
  for (const key of ['frontend', 'backend', 'database']) {
    if (!catalog[key].some(item => item.id === config[key]))
      throw new Error('The template contains an unsupported stack.');
    output[key] = config[key];
  }
  if (
    (output.frontend === 'none' && output.backend === 'none') ||
    !catalog.backend.find(item => item.id === output.backend).databases.includes(output.database)
  )
    throw new Error('The template stack combination is invalid.');
  if (config.starter !== undefined) {
    const starter = catalog.starter?.find(item => item.id === config.starter);
    if (!starter || !Object.entries(starter.stack).every(([key, value]) => output[key] === value))
      throw new Error('The example starter requires its matching stack.');
    output.starter = starter.id;
  }
  for (const key of ['install', 'git', 'commit']) {
    if (typeof config[key] !== 'boolean') throw new Error('The template initialization options are invalid.');
    output[key] = config[key];
  }
  if (output.commit && !output.git) throw new Error('Initialize Git before creating the first commit.');
  if (
    typeof config.groupId !== 'string' ||
    config.groupId.length > 150 ||
    !/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(config.groupId)
  )
    throw new Error('The template Group ID is invalid.');
  output.groupId = config.groupId;
  return { name: input.name.trim(), config: output };
}

export function parseTemplateFile(text, catalog) {
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > 65536)
    throw new Error('Template files must not exceed 64 KB.');
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error('Cannot read the JSON template file.');
  }
  if (
    file?.format !== 'stackforge-presets' ||
    file.version !== 1 ||
    !Array.isArray(file.templates) ||
    file.templates.length > 20
  )
    throw new Error('Unsupported template format or more than 20 templates.');
  const templates = file.templates.map(item => normalizeTemplate(item, catalog));
  if (new Set(templates.map(item => item.name)).size !== templates.length)
    throw new Error('The template file contains duplicate names.');
  return templates;
}
