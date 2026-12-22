import { useEffect, useRef, useState } from 'react';
import type { GameId } from '../../../shared/i18n';
import type { RecordEntry, RecordsResponse, Standing } from '../../../shared/protocol';

/** Null when the server cannot be reached or the database is down. */
export async function fetchRecords(): Promise<RecordsResponse | null> {
  try {
    const res = await fetch('/api/records', { credentials: 'same-origin' });
    if (!res.ok) return null;
    return (await res.json()) as RecordsResponse;
  } catch {
    return null;
  }
}

/**
 * Whether `score` earns a place in a top list. Compared with the score itself rather than a stored row,
 * because the game's own write may not be in the list yet (or may already be): only strictly better
 * entries count, so both cases give the same answer.
 */
export function entersTop(top: RecordEntry[], score: number, size = 10): boolean {
  return score > 0 && top.filter((e) => e.score > score).length < size;
}

/** Ids of the players whose final score made the game's top list; filled in once the final phase has started. */
export function useRecordBadges(game: GameId, standings: Standing[], active: boolean): Set<string> {
  const [ids, setIds] = useState<Set<string>>(() => new Set());
  const latest = useRef(standings);
  latest.current = standings;

  useEffect(() => {
    if (!active) return;
    let alive = true;
    void fetchRecords().then((r) => {
      if (!alive || !r || !r.enabled) return;
      const top = r.games[game]?.top ?? [];
      setIds(new Set(latest.current.filter((s) => entersTop(top, s.score)).map((s) => s.id)));
    });
    return () => {
      alive = false;
    };
  }, [active, game]);

  return ids;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`;
}
