import type { Server } from '../types';
import { getTagOptions, matchesAnyTag, type TagOption } from './tags';

export const SERVER_TAG_MAX_LENGTH = 64;

export const getServerTagList = (server: Server): string[] => {
  const tags: unknown = server.config?.tags;
  return Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === 'string') : [];
};

export const serverMatchesTags = (server: Server, selected: readonly string[]): boolean =>
  matchesAnyTag(getServerTagList(server), selected);

export const getServerTagOptions = (servers: readonly Server[]): TagOption[] =>
  getTagOptions(servers.map(getServerTagList));
