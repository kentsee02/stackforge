// @ts-check
export const composePorts = Object.freeze({ mysql: 3306, postgres: 5432, sqlserver: 1433 });

/** @param {Pick<import('./project-record.mjs').ProjectRecord, 'frontend' | 'backend' | 'database'>} project */
export function defaultPorts(project) {
  const database = /** @type {Readonly<Record<string, number | undefined>>} */ (composePorts)[project.database];
  return {
    ...(project.frontend !== 'none' && { frontend: 5173 }),
    ...(project.backend !== 'none' && { backend: 8080 }),
    ...(database && { database })
  };
}
