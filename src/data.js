import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, '../data');
export const restaurants = JSON.parse(fs.readFileSync(path.join(dataDir, 'restaurants.json'), 'utf8'));
export const dishes = JSON.parse(fs.readFileSync(path.join(dataDir, 'dishes.json'), 'utf8'));
export const intents = JSON.parse(fs.readFileSync(path.join(dataDir, 'intents.json'), 'utf8'));
