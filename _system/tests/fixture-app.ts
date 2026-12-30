import {createApp, type AppOptions} from '../server/index.ts';

// Local HTML fixtures own their bundles even when a browser run exports another build.
export async function createFixtureApp(dist: string, options: AppOptions) {
  const previous = process.env.WORKBENCH_DIST_DIR;
  process.env.WORKBENCH_DIST_DIR = dist;
  try {
    return await createApp(options);
  } finally {
    if (previous === undefined) delete process.env.WORKBENCH_DIST_DIR;
    else process.env.WORKBENCH_DIST_DIR = previous;
  }
}
