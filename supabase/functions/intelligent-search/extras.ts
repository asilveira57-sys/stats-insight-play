// Pesquisa Inteligente — regras de competição, temporada, campeão e próximos jogos.
// Separado do index.ts para manter as correções de 12/2026 num lugar só.

export type PrimaryKey =
  | "serie_a"
  | "serie_b"
  | "copa_do_brasil"
  | "libertadores"
  | "sulamericana"
  | "premier"
  | "laliga"
  | "champions"
  | "copa_do_mundo";

type Primary = { key: PrimaryKey; ligaId: string | null; name: string; cup: boolean; european: boolean; re: RegExp };

// Ordem importa: o mais específico primeiro ("copa do brasil" antes de "brasil", "série b" antes de "brasileirão").
export const PRIMARY_LEAGUES: Primary[] = [
  { key: "copa_do_mundo", ligaId: "9d3286d2-94c1-4f31-8a1a-d5eb41e12741", name: "Copa do Mundo", cup: true, european: false, re: /\b(copa do mundo|mundial de selecoes|world cup)\b/ },
  { key: "copa_do_brasil", ligaId: "dadb34d3-3d0b-4e0a-a25c-10cbde5dbafd", name: "Copa do Brasil", cup: true, european: false, re: /\bcopa do brasil\b/ },
  { key: "libertadores", ligaId: "a05c6f7e-7a3e-493a-81ab-5c54f59c8b05", name: "Copa Libertadores", cup: true, european: false, re: /\blibertadores\b/ },
  { key: "sulamericana", ligaId: "2d5b75cf-d9c5-411b-92f9-71116545f0f0", name: "Copa Sul-Americana", cup: true, european: false, re: /\b(sul.?americana|sudamericana)\b/ },
  { key: "serie_b", ligaId: "4bd93ea3-e490-4c34-932d-0f59bf5c8268", name: "Campeonato Brasileiro Série B", cup: false, european: false, re: /\b(serie b|brasileirao b|segunda divisao)\b/ },
  { key: "serie_a", ligaId: "c47cb84c-8cb0-444b-a2b7-9f328c20cc72", name: "Campeonato Brasileiro Série A", cup: false, european: false, re: /\b(brasileirao|brasileiro|serie a)\b/ },
  { key: "champions", ligaId: "2a51f48b-0a9c-486e-a0e9-c2c9068e2159", name: "UEFA Champions League", cup: true, european: true, re: /\b(champions|liga dos campeoes)\b/ },
  { key: "premier", ligaId: "a24cb871-c117-4e33-b65a-70bfee62acb5", name: "Premier League", cup: false, european: true, re: /\b(premier league|premier|campeonato ingles)\b/ },
  { key: "laliga", ligaId: "331d66fd-6c1c-4f58-b5b1-3bb4658b7383", name: "LaLiga", cup: false, european: true, re: /\b(la ?liga|campeonato espanhol)\b/ },
];

export function pickPrimaryLeague(normQuery: string): Primary | null {
  return PRIMARY_LEAGUES.find((p) => p.re.test(normQuery)) ?? null;
}

export function primaryById(ligaId: string | null | undefined): Primary | null {
  if (!ligaId) return null;
  return PRIMARY_LEAGUES.find((p) => p.ligaId === ligaId) ?? null;
}

export function todayISO(): string {
  return new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10); // horário de Brasília
}

/** Limite para descartar datas absurdas (ex.: 2071 gravado no lugar de 1971) */
export function maxSaneDate(): string {
  return new Date(Date.now() + 400 * 86400_000).toISOString().slice(0, 10);
}

export type Range = { from: string; to: string; label: string };

/** Janela da temporada. Europa: julho a junho (year = ano em que começa). Demais: ano civil. */
export function seasonRange(p: Primary | null, year: number): Range {
  if (p?.european) return { from: `${year}-07-01`, to: `${year + 1}-06-30`, label: `${year}/${String(year + 1).slice(2)}` };
  return { from: `${year}-01-01`, to: `${year}-12-31`, label: String(year) };
}

/** Temporada "atual" de uma competição: a mais recente que já tem jogo disputado. */
export async function currentSeasonRange(supabase: any, p: Primary | null, ligaId: string): Promise<Range | null> {
  const { data } = await supabase
    .from("partidas")
    .select("data")
    .eq("liga_id", ligaId)
    .eq("status", "finished")
    .not("gols_casa", "is", null)
    .lte("data", todayISO())
    .order("data", { ascending: false })
    .range(0, 0);
  const last = data?.[0]?.data as string | undefined;
  if (!last) return null;
  const y = Number(last.slice(0, 4));
  const m = Number(last.slice(5, 7));
  if (p?.european) return seasonRange(p, m >= 7 ? y : y - 1);
  return seasonRange(p, y);
}

export async function countScheduled(supabase: any, ligaId: string, range: Range): Promise<number> {
  const { count } = await supabase
    .from("partidas")
    .select("id", { count: "exact", head: true })
    .eq("liga_id", ligaId)
    .gte("data", range.from)
    .lte("data", range.to)
    .neq("status", "finished");
  return count ?? 0;
}

async function teamNames(supabase: any, ids: string[]) {
  const { data } = ids.length ? await supabase.from("times").select("id, nome, slug").in("id", ids) : { data: [] };
  return new Map((data || []).map((t: any) => [t.id, t]));
}

/**
 * Campeão de copa: o último jogo da temporada é a final.
 * - Final ainda não disputada → devolve a final marcada.
 * - Final empatada → não sabemos os pênaltis; devolve o placar sem apontar campeão.
 */
export async function resolveCupFinal(supabase: any, ligaId: string, range: Range) {
  const { data } = await supabase
    .from("partidas")
    .select("id, slug, data, hora, status, gols_casa, gols_fora, time_casa_id, time_fora_id")
    .eq("liga_id", ligaId)
    .gte("data", range.from)
    .lte("data", range.to)
    .order("data", { ascending: false })
    .order("hora", { ascending: false })
    .range(0, 0);
  const f = data?.[0];
  if (!f) return null;
  const tm = await teamNames(supabase, [f.time_casa_id, f.time_fora_id].filter(Boolean));
  const home: any = tm.get(f.time_casa_id);
  const away: any = tm.get(f.time_fora_id);
  const played = f.status === "finished" && f.gols_casa != null && f.gols_fora != null;
  let winner: any = null;
  if (played && f.gols_casa !== f.gols_fora) winner = f.gols_casa > f.gols_fora ? home : away;
  return { match: f, home, away, played, winner };
}

const WC_PT: Record<string, string> = {
  spain: "Espanha", argentina: "Argentina", england: "Inglaterra", france: "França", brazil: "Brasil",
  germany: "Alemanha", portugal: "Portugal", netherlands: "Holanda", belgium: "Bélgica", morocco: "Marrocos",
  norway: "Noruega", switzerland: "Suíça", usa: "Estados Unidos", mexico: "México", colombia: "Colômbia",
  croatia: "Croácia", japan: "Japão", uruguay: "Uruguai", italy: "Itália", egypt: "Egito", canada: "Canadá",
};
export function wcName(name: string | null | undefined): string {
  if (!name) return "—";
  return WC_PT[name.toLowerCase()] ?? name;
}

/** Campeão da Copa do Mundo 2026 pelas tabelas próprias da Copa */
export async function resolveWorldCup2026Final(supabase: any) {
  const { data } = await supabase
    .from("world_cup_2026_matches")
    .select("id, match_date, status, home_score, away_score, home_team_id, away_team_id, winner_team_id, stage")
    .eq("stage", "final")
    .range(0, 0);
  const f = data?.[0];
  if (!f) return null;
  const { data: teams } = await supabase.from("world_cup_2026_teams").select("id, name").in("id", [f.home_team_id, f.away_team_id].filter(Boolean));
  const tm = new Map((teams || []).map((t: any) => [t.id, t.name]));
  const home = wcName(tm.get(f.home_team_id) as string);
  const away = wcName(tm.get(f.away_team_id) as string);
  const played = f.status === "finished" && f.home_score != null;
  let winner: string | null = null;
  if (f.winner_team_id) winner = wcName(tm.get(f.winner_team_id) as string);
  else if (played && f.home_score !== f.away_score) winner = f.home_score > f.away_score ? home : away;
  return { home, away, played, winner, score: played ? `${f.home_score} x ${f.away_score}` : null, date: String(f.match_date).slice(0, 10) };
}

/** Próximos jogos (ainda não disputados) de uma competição ou de um time */
export async function upcomingMatches(supabase: any, opts: { ligaId?: string; teamId?: string; limit?: number; lastOfSeason?: Range }) {
  const cols = "id, slug, data, hora, status, gols_casa, gols_fora, time_casa_id, time_fora_id, liga_id";
  if (opts.lastOfSeason && opts.ligaId) {
    const { data } = await supabase
      .from("partidas")
      .select(cols)
      .eq("liga_id", opts.ligaId)
      .gte("data", opts.lastOfSeason.from)
      .lte("data", opts.lastOfSeason.to)
      .order("data", { ascending: false })
      .range(0, 0);
    return data || [];
  }
  const base = () =>
    supabase.from("partidas").select(cols).neq("status", "finished").gte("data", todayISO()).lte("data", maxSaneDate());
  if (opts.teamId) {
    const [h, a] = await Promise.all([
      base().eq("time_casa_id", opts.teamId).order("data").range(0, (opts.limit ?? 5) - 1),
      base().eq("time_fora_id", opts.teamId).order("data").range(0, (opts.limit ?? 5) - 1),
    ]);
    return [...(h.data || []), ...(a.data || [])]
      .sort((x: any, y: any) => `${x.data}${x.hora ?? ""}`.localeCompare(`${y.data}${y.hora ?? ""}`))
      .slice(0, opts.limit ?? 5);
  }
  const { data } = await base().eq("liga_id", opts.ligaId).order("data").order("hora").range(0, (opts.limit ?? 5) - 1);
  return data || [];
}

export function dataBR(iso: string | null | undefined): string {
  if (!iso) return "";
  const [y, m, d] = String(iso).slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

export function isRelegationQuestion(n: string): boolean {
  return /\b(lanterna|ultimo colocado|ultima colocacao|rebaixad|rebaixamento|z ?-?4|zona da degola|degola)\b/.test(n);
}

export function isNextMatchQuestion(n: string): boolean {
  return /\b(quando (e|sera|vai ser|joga)|proxim[oa]s? (jogo|jogos|partida|partidas|rodada|adversario)|que horas|que dia|data d[ao] (jogo|final|partida)|vai jogar)\b/.test(n);
}

/** Frase do time numa pergunta de próximo jogo: "quando o palmeiras joga" → "palmeiras" */
export function teamPhraseForNext(n: string): string {
  return n
    .replace(/\?/g, " ")
    .replace(/\b(quando|que horas|que dia|data|proxim[oa]s?|jogo|jogos|partida|partidas|rodada|adversario|e|sera|vai|ser|joga|jogar|do|da|de|dos|das|o|a|os|as|contra|qual|quem)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Artigo certo para o nome da competição: "o Campeonato Brasileiro", "a Copa do Brasil" */
export function artigoLiga(name: string | null | undefined): "o" | "a" {
  const n = (name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return /^(campeonato|brasileirao|torneio|mundial)\b/.test(n) ? "o" : "a";
}
/** "da"/"do", "na"/"no" conforme o nome da competição */
export function prepLiga(prep: "de" | "em", name: string | null | undefined): string {
  const a = artigoLiga(name);
  if (prep === "de") return a === "o" ? "do" : "da";
  return a === "o" ? "no" : "na";
}
