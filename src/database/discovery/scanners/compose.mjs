import { composeConfigFiles as composeFiles } from '../../../workspace/repository/repository-layout.mjs';
import { composeImageName, composeImages } from '../../discovered-compose.mjs';
import { engines, projectText } from '../shared.mjs';

export async function scanComposeServices({ folder, directory, add }) {
  for (const file of composeFiles) {
    const text = await projectText(folder, file);
    if (!text) continue;
    for (const [service, reference] of composeImages(text)) {
      const image = composeImageName(reference);
      const engine = engines[image];
      if (engine)
        add(directory, file, service, {
          engine,
          kind: 'compose',
          status: 'unverified',
          ...(image === 'mariadb' && { variant: 'mariadb' })
        });
    }
  }
}
