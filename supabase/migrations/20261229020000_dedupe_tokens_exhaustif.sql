-- Winala doublons, patch exhaustif (2026-12-29, a valider par Maxime).
-- Remplace UNIQUEMENT la fonction de jetons utilisee par les 4 RPC deja
-- en place (tracker, totaux, cartes, recherche). Aucune ligne scellee
-- supprimee ou reecrite. Idempotent.
-- Corrections vs version precedente :
-- 1) accents complets : a-tilde (Famalicao), o-tilde, s/g turcs, etc.
--    L'ancienne table oubliait le a-tilde, Casa Pia - Famalicao echappait.
-- 2) synonymes de noms traduits (francais Paryaj <-> SportScore) :
--    Palerme/Palermo, Padoue/Padova, Valence/Valencia, Seville/Sevilla,
--    Barcelone/Barcelona, Corogne/Coruna, Sud Tyrol/Sudtirol, etc.
-- 3) mots generiques retires : calcio, foot, wanderers.
create or replace function public.winala_team_tokens(p_name text)
returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(distinct canon), '{}')
  from (
    select case t
      when 'francfort' then 'frankfurt'
      when 'augsbourg' then 'augsburg'
      when 'cologne' then 'koln'
      when 'mayence' then 'mainz'
      when 'hambourg' then 'hamburg'
      when 'fribourg' then 'freiburg'
      when 'brunswick' then 'braunschweig'
      when 'magdebourg' then 'magdeburg'
      when 'nuremberg' then 'nurnberg'
      when 'hanovre' then 'hannover'
      when 'wolfsbourg' then 'wolfsburg'
      when 'rome' then 'roma'
      when 'bologne' then 'bologna'
      when 'come' then 'como'
      when 'parme' then 'parma'
      when 'naples' then 'napoli'
      when 'padoue' then 'padova'
      when 'tyrol' then 'sudtirol'
      when 'sud' then 'sudtirol'
      when 'verone' then 'verona'
      when 'palerme' then 'palermo'
      when 'espanyol' then 'espanol'
      when 'barcelone' then 'barcelona'
      when 'seville' then 'sevilla'
      when 'corogne' then 'coruna'
      when 'valence' then 'valencia'
      when 'cadix' then 'cadiz'
      when 'cordoue' then 'cordoba'
      when 'gerone' then 'girona'
      when 'grenade' then 'granada'
      when 'majorque' then 'mallorca'
      when 'goztepe' then 'goztep'
      when 'levadiakos' then 'levadeiakos'
      when 'monchengladbach' then 'gladbach'
      when 'lisbon' then 'sporting'
      when 'athenes' then 'athens'
      when 'genes' then 'genoa'
      when 'turin' then 'torino'
      when 'bruges' then 'brugge'
      when 'gantoise' then 'gent'
      when 'nimegue' then 'nijmegen'
      else t
    end as canon
    from unnest(regexp_split_to_array(
      translate(
        replace(replace(replace(lower(coalesce(p_name, '')),
          'œ', 'oe'), 'æ', 'ae'), 'ß', 'ss'),
        'àáâãäåèéêëìíîïòóôõöùúûüýÿñçşğıøłđćčžšŕřĺľńňőűășț',
        'aaaaaaeeeeiiiiooooouuuuyyncsgioldcczsrrllnnouast'),
      '[^a-z0-9]+')) as t
    where length(t) >= 3
      and t not in ('fc','cf','sc','ac','rc','cs','cd','ud','sd','club',
                    'de','la','le','the','and','st','afc','sad','cp','sk',
                    'fk','as','ss','us','ca','calcio','foot','wanderers')
  ) s;
$$;
