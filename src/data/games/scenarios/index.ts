import { pack1 } from './testYourToast.pack1';
import { pack2 } from './testYourToast.pack2';
import { pack3 } from './testYourToast.pack3';
import { pack4 } from './testYourToast.pack4';
import { pack5 } from './testYourToast.pack5';
import { pack6 } from './testYourToast.pack6';
import { pack7 } from './testYourToast.pack7';
import { pack8 } from './testYourToast.pack8';
import { pack9 } from './testYourToast.pack9';
import { pack10 } from './testYourToast.pack10';
import { pack11 } from './testYourToast.pack11';
import { pack12 } from './testYourToast.pack12';
import type { ScenarioPack } from '../types';

/**
 * Every Test Your Toast pack. The game loads this file as ONE lazy chunk and builds each round from all of it, so a
 * round mixes themes instead of replaying one pack.
 */
export const ALL_PACKS: ScenarioPack[] = [
  pack1, pack2, pack3, pack4, pack5, pack6, pack7, pack8, pack9, pack10, pack11, pack12,
];
