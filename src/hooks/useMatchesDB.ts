import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

interface Partida {
  id: string;
  data: string;
  hora: string | null;
  gols_casa: number | null;
  gols_fora: number | null;
  status: 'scheduled' | 'live' | 'finished' | 'postponed' | 'cancelled' | null;
  rodada: number | null;
  liga: {
    id: string;
    nome: string;
    logo_url: string | null;
    codigo_api: string | null;
  } | null;
  time_casa: {
    id: string;
    nome: string;
    escudo_url: string | null;
    cores: { primary: string; secondary: string } | null;
  } | null;
  time_fora: {
    id: string;
    nome: string;
    escudo_url: string | null;
    cores: { primary: string; secondary: string } | null;
  } | null;
}

interface Liga {
  id: string;
  nome: string;
  pais: string | null;
  logo_url: string | null;
  codigo_api: string | null;
  ativa: boolean | null;
}

interface Standing {
  position: number;
  team: string;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  gf: number;
  ga: number;
  gd: number;
  points: number;
}

// Format date for display (using Brazilian timezone)
const formatDate = (dateStr: string): string => {
  // Parse the date as local date (YYYY-MM-DD format from database)
  const [year, month, day] = dateStr.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return date.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
};

// Format time for display (convert UTC to Brazilian time, UTC-3)
const formatTime = (timeStr: string | null): string => {
  if (!timeStr) return '--:--';
  // Parse UTC time and subtract 3 hours for Brazil timezone
  const [hours, minutes] = timeStr.split(':').map(Number);
  const brazilHours = (hours - 3 + 24) % 24;
  return `${brazilHours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`;
};

// Transform database match to UI format
const transformMatch = (match: Partida) => ({
  id: match.id,
  homeTeamId: match.time_casa?.id,
  awayTeamId: match.time_fora?.id,
  homeTeam: {
    name: match.time_casa?.nome || 'TBD',
    score: match.gols_casa,
    primaryColor: (match.time_casa?.cores as any)?.primary || '#6B7280',
    secondaryColor: (match.time_casa?.cores as any)?.secondary || '#FFFFFF',
  },
  awayTeam: {
    name: match.time_fora?.nome || 'TBD',
    score: match.gols_fora,
    primaryColor: (match.time_fora?.cores as any)?.primary || '#6B7280',
    secondaryColor: (match.time_fora?.cores as any)?.secondary || '#FFFFFF',
  },
  date: formatDate(match.data),
  time: formatTime(match.hora),
  league: match.liga?.nome || 'Unknown',
  leagueCode: match.liga?.codigo_api,
  status: match.status || 'scheduled',
  matchday: match.rodada,
  rawDate: match.data,
});

// Priority order for leagues (Brazilian first, then South American, then European)
const LEAGUE_PRIORITY: Record<string, number> = {
  'BSA': 1,  // Campeonato Brasileiro Série A
  'CDB': 2,  // Copa do Brasil ⭐
  'BSB': 3,  // Campeonato Brasileiro Série B
  'CLI': 4,  // Copa Libertadores
  'CSA': 5,  // Copa Sudamericana
  'CL': 6,   // UEFA Champions League
  'PL': 7,   // Premier League
  'PD': 8,   // La Liga
  'SA': 9,   // Serie A (Italy)
  'BL1': 10, // Bundesliga
  'FL1': 11, // Ligue 1
};

function getLeaguePriority(codigoApi: string | null): number {
  if (!codigoApi) return 100;
  return LEAGUE_PRIORITY[codigoApi] ?? 50;
}

// Hook to fetch leagues from database (sorted with Brazilian first)
export function useLeagues() {
  return useQuery({
    queryKey: ['db-leagues'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ligas')
        .select('*')
        .eq('ativa', true);

      if (error) throw error;
      
      // Sort by priority (Brazilian leagues first)
      const sorted = (data as Liga[]).sort((a, b) => {
        return getLeaguePriority(a.codigo_api) - getLeaguePriority(b.codigo_api);
      });
      
      return sorted;
    },
    staleTime: 1000 * 60 * 30, // 30 minutes
  });
}

// Hook to fetch matches from database with auto-refresh for live matches
export function useMatchesFromDB(options?: {
  leagueCode?: string;
  dateFrom?: string;
  dateTo?: string;
  status?: 'scheduled' | 'live' | 'finished' | 'postponed' | 'cancelled';
}) {
  return useQuery({
    queryKey: ['db-matches', options],
    queryFn: async () => {
      // Resolve league ID if needed
      let leagueId: string | null = null;
      if (options?.leagueCode) {
        const { data: league } = await supabase
          .from('ligas')
          .select('id')
          .eq('codigo_api', options.leagueCode)
          .maybeSingle();
        leagueId = league?.id || null;
      }

      // Fetch all records using pagination to avoid 1000-row limit
      const allRecords: any[] = [];
      let offset = 0;
      const batchSize = 1000;
      let hasMore = true;

      while (hasMore) {
        let query = supabase
          .from('partidas')
          .select(`
            id,
            data,
            hora,
            gols_casa,
            gols_fora,
            status,
            rodada,
            liga:ligas!partidas_liga_id_fkey(id, nome, logo_url, codigo_api),
            time_casa:times!partidas_time_casa_id_fkey(id, nome, escudo_url, cores),
            time_fora:times!partidas_time_fora_id_fkey(id, nome, escudo_url, cores)
          `)
          .order('data', { ascending: true })
          .order('hora', { ascending: true })
          .range(offset, offset + batchSize - 1);

        if (leagueId) {
          query = query.eq('liga_id', leagueId);
        }

        if (options?.dateFrom) {
          query = query.gte('data', options.dateFrom);
        }

        if (options?.dateTo) {
          query = query.lte('data', options.dateTo);
        }

        if (options?.status) {
          query = query.eq('status', options.status);
        }

        const { data, error } = await query;
        if (error) throw error;

        if (data && data.length > 0) {
          allRecords.push(...data);
          offset += batchSize;
          if (data.length < batchSize) hasMore = false;
        } else {
          hasMore = false;
        }
      }
      
      return (allRecords as unknown as Partida[]).map(transformMatch);
    },
    // Resultados e agenda só mudam quando a sincronização roda; não há por que
    // reconsultar o banco a cada 30 s para cada visitante com a página aberta.
    staleTime: 1000 * 60 * 5,
    // Só atualiza sozinho enquanto houver jogo ao vivo na lista.
    refetchInterval: (query) =>
      query.state.data?.some((m) => m.status === 'live') ? 1000 * 60 : false,
  });
}

// Hook to fetch today's matches from database
export function useTodayMatchesFromDB() {
  const today = new Date().toISOString().split('T')[0];
  return useMatchesFromDB({ dateFrom: today, dateTo: today });
}

// Hook to fetch upcoming matches from database
export function useUpcomingMatchesFromDB(days: number = 7) {
  const today = new Date();
  const dateFrom = today.toISOString().split('T')[0];
  const dateTo = new Date(today);
  dateTo.setDate(dateTo.getDate() + days);
  
  return useMatchesFromDB({ 
    dateFrom, 
    dateTo: dateTo.toISOString().split('T')[0],
    status: 'scheduled'
  });
}

// Hook to fetch recent results from database
export function useRecentResultsFromDB(days: number = 3) {
  const today = new Date();
  const dateTo = today.toISOString().split('T')[0];
  const dateFrom = new Date(today);
  dateFrom.setDate(dateFrom.getDate() - days);
  
  return useMatchesFromDB({ 
    dateFrom: dateFrom.toISOString().split('T')[0], 
    dateTo,
    status: 'finished'
  });
}

// Hook to fetch live matches from database with real-time updates
export function useLiveMatchesFromDB() {
  return useQuery({
    queryKey: ['db-live-matches'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('partidas')
        .select(`
          id,
          data,
          hora,
          gols_casa,
          gols_fora,
          status,
          rodada,
          liga:ligas!partidas_liga_id_fkey(id, nome, logo_url, codigo_api),
          time_casa:times!partidas_time_casa_id_fkey(id, nome, escudo_url, cores),
          time_fora:times!partidas_time_fora_id_fkey(id, nome, escudo_url, cores)
        `)
        .eq('status', 'live');

      if (error) throw error;
      
      return (data as unknown as Partida[]).map(transformMatch);
    },
    staleTime: 1000 * 30,
    // Com jogo ao vivo, atualiza a cada minuto; sem jogo, confere a cada 10 min.
    refetchInterval: (query) => ((query.state.data?.length ?? 0) > 0 ? 1000 * 60 : 1000 * 60 * 10),
  });
}

// Hook to trigger manual sync
export function useSyncFootballData() {
  return useQuery({
    queryKey: ['sync-football-data'],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke('sync-football-data');
      
      if (error) throw error;
      return data;
    },
    enabled: false, // Only run when manually triggered
  });
}

// Hook to get match count by league (today only)
export function useMatchCountByLeague() {
  return useQuery({
    queryKey: ['db-match-count-by-league-today'],
    queryFn: async () => {
      const today = new Date().toISOString().split('T')[0];

      const { data, error } = await supabase
        .from('partidas')
        .select(`
          liga:ligas!partidas_liga_id_fkey(codigo_api)
        `)
        .eq('data', today);

      if (error) throw error;

      const counts: Record<string, number> = {};
      data?.forEach((match: { liga: { codigo_api: string | null } | null }) => {
        const code = match.liga?.codigo_api;
        if (code) {
          counts[code] = (counts[code] || 0) + 1;
        }
      });
      
      return counts;
    },
    staleTime: 1000 * 60 * 10, // 10 minutes
  });
}

// Hook to get the most recent match date for a specific league
export function useLatestMatchDateByLeague(leagueCode: string | null) {
  return useQuery({
    queryKey: ['db-latest-match-date', leagueCode],
    queryFn: async () => {
      if (!leagueCode) return null;
      
      // Get the league ID first
      const { data: league } = await supabase
        .from('ligas')
        .select('id')
        .eq('codigo_api', leagueCode)
        .maybeSingle();
      
      if (!league) return null;

      // Get the most recent match date for this league
      const today = new Date().toISOString().split('T')[0];
      
      // First, try to find matches on or after today (upcoming matches)
      const { data: upcomingMatch } = await supabase
        .from('partidas')
        .select('data')
        .eq('liga_id', league.id)
        .gte('data', today)
        .order('data', { ascending: true })
        .limit(1)
        .maybeSingle();
      
      if (upcomingMatch) {
        return upcomingMatch.data;
      }

      // If no upcoming matches, get the most recent past match
      const { data: pastMatch } = await supabase
        .from('partidas')
        .select('data')
        .eq('liga_id', league.id)
        .lt('data', today)
        .order('data', { ascending: false })
        .limit(1)
        .maybeSingle();
      
      return pastMatch?.data || null;
    },
    enabled: !!leagueCode,
    staleTime: 1000 * 60 * 5, // 5 minutes
  });
}
