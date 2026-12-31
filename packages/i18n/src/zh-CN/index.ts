import type { DeepMessages } from '../types.js';
import { chat } from './chat.js';
import { common } from './common.js';
import { desktop } from './desktop.js';
import { errors } from './errors.js';
import { mobile } from './mobile.js';
import { stats } from './stats.js';
import { updates } from './updates.js';

export const messages = {
  common,
  chat,
  stats,
  updates,
  errors,
  desktop,
  mobile,

} as const;

export type Messages = DeepMessages<typeof messages>;

export { chat, common, desktop, errors, mobile, stats, updates };
