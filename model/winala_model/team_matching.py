"""Paryaj Lakay <-> Winala team matching (step 3, December 2026).

Canonical names are football-data.co.uk spellings: that free history is
already in the repo (winala_model.data, the backtest) and is the planned
no-paid-API training source. Production SportScore names live in Supabase
(stopped when this was written), so they are NOT claimed here.

Rules, no exceptions: a match is accepted only when its league is covered,
both teams resolve inside THAT league (explicit verified alias, or exact
equality after accent/legal-form normalisation, unique), both targets are
in the league's known history, home != away, the kickoff parses, and no
team appears twice on the same UTC day in the accepted set. No fuzzy
matching is ever accepted automatically. When reference fixtures are
supplied, league+home+away must also exist there within the time tolerance;
a fixture missing from a supplied reference is rejected, so only pass a
reference known to be complete for the horizon (football-data fixtures.csv
held 9 stale rows on 2026-12-17 and must not be used blindly).
Rejected matches are returned with reasons, never dropped silently.
"""
from __future__ import annotations
import re, unicodedata
from collections import Counter
from datetime import datetime, timedelta

DIVISIONS={"pl":"E0","bundesliga":"D1","bundesliga2":"D2","seriea":"I1","serieb":"I2","liga":"SP1","liga2":"SP2","l1":"F1","l2":"F2","liga-pt":"P1","super-lig":"T1","super-league-gr":"G1","championship":"E1","scotland":"SC0","eredivisie":"N1","jupiler":"B1"}
# Explicit aliases verified 2026-12-17: every Paryaj name below was read
# live that day and checked against the current-season football-data team
# list of the same league (1:1, e.g. FC Cologne=FC Koln, Goztepe SK=Goztep,
# Istanbul Basaksehir FK=Buyuksehyr, Real Sociedad B kept distinct).
ALIASES={'pl': {'AFC Bournemouth': 'Bournemouth', 'Arsenal FC': 'Arsenal', 'Aston Villa': 'Aston Villa', 'Brentford FC': 'Brentford', 'Brighton & Hove Albion FC': 'Brighton', 'Chelsea FC': 'Chelsea', 'Coventry City': 'Coventry', 'Crystal Palace': 'Crystal Palace', 'Everton FC': 'Everton', 'Fulham FC': 'Fulham', 'Hull City': 'Hull', 'Ipswich Town': 'Ipswich', 'Leeds United': 'Leeds', 'Liverpool FC': 'Liverpool', 'Manchester City FC': 'Man City', 'Manchester United FC': 'Man United', 'Newcastle United FC': 'Newcastle', 'Nottingham Forest': "Nott'm Forest", 'Sunderland AFC': 'Sunderland', 'Tottenham Hotspur FC': 'Tottenham'}, 'bundesliga': {'Bayer Leverkusen': 'Leverkusen', 'Bayern Munich': 'Bayern Munich', 'Borussia Dortmund': 'Dortmund', 'Borussia Mönchengladbach': "M'gladbach", 'Eintracht Francfort': 'Ein Frankfurt', 'FC Augsbourg': 'Augsburg', 'FC Cologne': 'FC Koln', 'FSV Mayence': 'Mainz', 'Hambourg SV': 'Hamburg', 'RB Leipzig': 'RB Leipzig', 'SC Fribourg': 'Freiburg', 'SC Paderborn': 'Paderborn', 'SV 07 Elversberg': 'Elversberg', 'Schalke 04': 'Schalke 04', 'TSG Hoffenheim': 'Hoffenheim', 'Union Berlin': 'Union Berlin', 'Vfb Stuttgart': 'Stuttgart', 'Werder Brême': 'Werder Bremen'}, 'bundesliga2': {'1. FC Heidenheim': 'Heidenheim', 'Arminia Bielefeld': 'Bielefeld', 'Eintracht Brunswick': 'Braunschweig', 'Energie Cottbus': 'Cottbus', 'FC Kaiserslautern': 'Kaiserslautern', 'FC Magdebourg': 'Magdeburg', 'FC Nuremberg': 'Nurnberg', 'FC St. Pauli': 'St Pauli', 'Greuther Fürth': 'Greuther Furth', 'Hanovre 96': 'Hannover', 'Hertha Berlin': 'Hertha', 'Holstein Kiel': 'Holstein Kiel', 'Karlsruhe SC': 'Karlsruhe', 'SG Dynamo Dresden': 'Dresden', 'SV Darmstadt 98': 'Darmstadt', 'VFL Bochum': 'Bochum', 'VfL 1899 Osnabruck': 'Osnabruck', 'VfL Wolfsbourg': 'Wolfsburg'}, 'seriea': {'AC Monza': 'Monza', 'ACF Fiorentina': 'Fiorentina', 'AS Rome': 'Roma', 'Atalanta Bergame': 'Atalanta', 'Bologne FC': 'Bologna', 'Cagliari Calcio': 'Cagliari', 'Côme 1907': 'Como', 'Frosinone Calcio': 'Frosinone', 'Genoa CFC': 'Genoa', 'Inter Milan': 'Inter', 'Juventus Turin': 'Juventus', 'Lazio Rome': 'Lazio', 'Milan AC': 'Milan', 'Parme Calcio': 'Parma', 'SSC Naples': 'Napoli', 'Sassuolo': 'Sassuolo', 'Torino FC': 'Torino', 'US Lecce': 'Lecce', 'Udinese Calcio': 'Udinese', 'Venezia': 'Venezia'}, 'serieb': {'Ascoli Calcio': 'Ascoli', 'Calcio Padoue': 'Padova', 'Cesena FC': 'Cesena', 'Empoli FC': 'Empoli', 'FC Sud Tyrol': 'Sudtirol', 'Hellas Vérone': 'Verona', 'LR Vicenza': 'Vicenza', 'Modena FC': 'Modena', 'Palerme FC': 'Palermo', 'SS Arezzo': 'Arezzo', 'Sampdoria Gênes': 'Sampdoria', 'US Catanzaro': 'Catanzaro', 'US Cremonese': 'Cremonese', 'Virtus Entella': 'Virtus Entella'}, 'liga': {'Athletic Bilbao': 'Ath Bilbao', 'Atlético Madrid': 'Ath Madrid', 'CA Osasuna': 'Osasuna', 'CF Elche': 'Elche', 'Celta Vigo': 'Celta', 'Deportivo Alaves': 'Alaves', 'Espanyol Barcelone': 'Espanol', 'FC Barcelone': 'Barcelona', 'FC Séville': 'Sevilla', 'Getafe CF': 'Getafe', 'La Corogne': 'La Coruna', 'Levante UD': 'Levante', 'Malaga CF': 'Malaga', 'Racing Santander': 'Santander', 'Rayo Vallecano': 'Vallecano', 'Real Betis Balompié': 'Betis', 'Real Madrid': 'Real Madrid', 'Real Sociedad': 'Sociedad', 'Valence CF': 'Valencia', 'Villarreal CF': 'Villarreal'}, 'liga2': {'AD Ceuta': 'Ceuta', 'Albacete': 'Albacete', 'Burgos CF': 'Burgos', 'CD Leganes': 'Leganes', 'CD Tenerife': 'Tenerife', 'Cadix CF': 'Cadiz', 'Castellon': 'Castellon', 'Cordoue': 'Cordoba', 'FC Andorra': 'Andorra', 'FC Gérone': 'Girona', 'Grenade CF': 'Granada', 'Majorque': 'Mallorca', 'Real Oviedo': 'Oviedo', 'Real Sociedad San Sebastian B': 'Sociedad B', 'Real Valladolid': 'Valladolid', 'SD Eibar': 'Eibar', 'Sporting Gijon': 'Sp Gijon', 'UD Almeria': 'Almeria'}, 'liga-pt': {'Academico de Viseu FC': 'Academico Viseu', 'Benfica Lisbonne': 'Benfica', 'CD Santa Clara': 'Santa Clara', 'CS Maritimo': 'Maritimo', 'Casa Pia AC': 'Casa Pia', 'Estoril-Praia': 'Estoril', 'Estrela Amadora': 'Estrela', 'FC Alverca SAD': 'Alverca', 'FC Arouca': 'Arouca', 'FC Famalicao': 'Famalicao', 'FC Porto': 'Porto', 'Gil Vicente': 'Gil Vicente', 'Moreirense FC': 'Moreirense', 'Nacional da Madeira': 'Nacional', 'Rio Ave': 'Rio Ave', 'SC Braga': 'Sp Braga', 'Sporting CP': 'Sp Lisbon', 'Vitoria Guimaraes': 'Guimaraes'}, 'super-lig': {'Alanyaspor': 'Alanyaspor', 'Amed Sportif Faaliyetler': 'Amedspor', 'Besiktas': 'Besiktas', 'Corum FK': 'Corum', 'Erzurumspor FK': 'Erzurumspor', 'Eyupspor': 'Eyupspor', 'Fenerbahce': 'Fenerbahce', 'Galatasaray SK': 'Galatasaray', 'Gaziantep FK': 'Gaziantep', 'Genclerbirligi SK': 'Genclerbirligi', 'Goztepe SK': 'Goztep', 'Istanbul Basaksehir FK': 'Buyuksehyr', 'Kasimpasa': 'Kasimpasa', 'Kocaelispor': 'Kocaelispor', 'Konyaspor Club': 'Konyaspor', 'Rizespor': 'Rizespor', 'Samsunspor': 'Samsunspor', 'Trabzonspor': 'Trabzonspor'}, 'super-league-gr': {'AE Kifisia FC': 'Kifisia', 'AEK Athènes': 'AEK', 'APO Levadiakos FC': 'Levadeiakos', 'Aris Salonique': 'Aris', 'Asteras Tripolis': 'Asteras Tripolis', 'Atromitos': 'Atromitos', 'OFI Crète': 'OFI Crete', 'Olympiakos': 'Olympiakos', 'PAE PS Kalamata': 'Kalamata', 'PAOK Salonique': 'PAOK', 'POT Iraklis': 'Iraklis', 'Panathinaïkos': 'Panathinaikos', 'Panetolikos FC': 'Panetolikos', 'Volos NPS': 'Volos NFC'}}

# Coverage lot 1, verified 2026-12-17 against the live Paryaj catalogue
# (628 NotStarted matches) and the current-season football-data lists:
# Championship 24/24 teams, Scottish Premiership 12/12, Eredivisie 18/18,
# Belgian Pro League 18/18, 1:1 each (ADO La Haye=Den Haag, La Gantoise=
# Gent, FC Malines=Mechelen, Heart of Midlothian=Hearts, QPR, Wolves).
# A promoted team not listed here is rejected with its reason, as always.
ALIASES.update({'championship': {'West Bromwich Albion': 'West Brom',
                  'Sheffield United FC': 'Sheffield United',
                  'Swansea City': 'Swansea',
                  'Preston North End': 'Preston',
                  'Millwall FC': 'Millwall',
                  'Charlton Athletic': 'Charlton',
                  'Watford FC': 'Watford',
                  'Bolton Wanderers': 'Bolton',
                  'Bristol City': 'Bristol City',
                  'Cardiff City': 'Cardiff',
                  'Birmingham City': 'Birmingham',
                  'West Ham United FC': 'West Ham',
                  'Southampton FC': 'Southampton',
                  'Blackburn Rovers': 'Blackburn',
                  'Middlesbrough FC': 'Middlesbrough',
                  'Portsmouth FC': 'Portsmouth',
                  'Derby County': 'Derby',
                  'Lincoln City': 'Lincoln',
                  'Burnley FC': 'Burnley',
                  'Stoke City': 'Stoke',
                  'Norwich City FC': 'Norwich',
                  'Wolverhampton Wanderers FC': 'Wolves',
                  'Wrexham AFC': 'Wrexham',
                  'Queens Park Rangers': 'QPR'},
 'scotland': {'Motherwell FC': 'Motherwell',
              'Dundee FC': 'Dundee',
              'Dundee Utd': 'Dundee United',
              'Kilmarnock FC': 'Kilmarnock',
              'St Mirren': 'St Mirren',
              'Falkirk FC': 'Falkirk',
              'Hibernian FC': 'Hibernian',
              'St. Johnstone FC': 'St Johnstone',
              'Aberdeen FC': 'Aberdeen',
              'Celtic Glasgow': 'Celtic',
              'Glasgow Rangers': 'Rangers',
              'Heart of Midlothian FC': 'Hearts'},
 'eredivisie': {'SC Telstar': 'Telstar',
                'Willem II': 'Willem II',
                'Excelsior Rotterdam': 'Excelsior',
                'AZ Alkmaar': 'AZ Alkmaar',
                'Fortuna Sittard': 'For Sittard',
                'Sparta Rotterdam': 'Sparta Rotterdam',
                'FC Utrecht': 'Utrecht',
                'SC Heerenveen': 'Heerenveen',
                'NEC Nimègue': 'Nijmegen',
                'ADO La Haye': 'Den Haag',
                'Feyenoord Rotterdam': 'Feyenoord',
                'FC Twente': 'Twente',
                'SC Cambuur': 'Cambuur',
                'FC Groningue': 'Groningen',
                'Go Ahead Eagles': 'Go Ahead Eagles',
                'Ajax Amsterdam': 'Ajax',
                'PSV Eindhoven': 'PSV Eindhoven',
                'PEC Zwolle': 'Zwolle'},
 'jupiler': {'Royal Antwerp': 'Antwerp',
             'Oud-Heverlee Leuven': 'Oud-Heverlee Leuven',
             'SK Beveren': 'Beveren',
             'FC Malines': 'Mechelen',
             'Cercle Bruges': 'Cercle Brugge',
             'Zulte-Waregem': 'Waregem',
             'Lommel SK': 'Lommel SK',
             'RAAL La Louviere': 'RAAL La Louviere',
             'Royal Charleroi': 'Charleroi',
             'KRC Genk': 'Genk',
             'Standard Liège': 'Standard',
             'RSC Anderlecht': 'Anderlecht',
             'Saint-Trond': 'St Truiden',
             'KV Courtrai': 'Kortrijk',
             'Union Saint-Gilloise': 'St. Gilloise',
             'FC Bruges': 'Club Brugge',
             'KVC Westerlo': 'Westerlo',
             'La Gantoise': 'Gent'}})

# Seen live 2026-12-17, the one rejected match of the day: Mantova is in
# the current Serie B list (17 matches played), Juve Stabia matches exact.
ALIASES['serieb']['Mantova 1911']='Mantova'

# Legacy SportScore spellings, verified 2026-12-17 one by one: every name
# below was read from the unsettled ss- rows in production Supabase and
# checked against the same league's football-data team list AND an exact
# home/away result within the settlement tolerance. Without them the old
# tracker could never be settled from free results (61 of 118 matches
# matched; with them, all that have a real result do). Still exact aliases,
# never fuzzy.
LEGACY_ALIASES = {
 'bundesliga': {'1. FC Köln':'FC Koln','1. FC Union Berlin':'Union Berlin','1. FSV Mainz 05':'Mainz','Bayer 04 Leverkusen':'Leverkusen',"Borussia M'gladbach":"M'gladbach",'Eintracht Frankfurt':'Ein Frankfurt','FC Bayern München':'Bayern Munich','Hamburger SV':'Hamburg','SC Paderborn 07':'Paderborn','SV Werder Bremen':'Werder Bremen','VfB Stuttgart':'Stuttgart'},
 'bundesliga2': {'1. FC Kaiserslautern':'Kaiserslautern','1. FC Magdeburg':'Magdeburg','1. FC Nürnberg':'Nurnberg','Darmstadt 98':'Darmstadt','Eintracht Braunschweig':'Braunschweig','Hannover 96':'Hannover','Hertha BSC':'Hertha','Karlsruher SC':'Karlsruhe','SpVgg Greuther Fürth':'Greuther Furth','VfL Bochum 1848':'Bochum','VfL Osnabrück':'Osnabruck','VfL Wolfsburg':'Wolfsburg'},
 'l1': {'Olympique Lyonnais':'Lyon','Olympique de Marseille':'Marseille','Paris Saint-Germain':'Paris SG','Stade Brestois':'Brest','Stade Rennais':'Rennes'},
 'liga': {'Athletic Club':'Ath Bilbao','Deportivo Alavés':'Alaves','Deportivo La Coruña':'La Coruna','Espanyol':'Espanol','Racing de Santander':'Santander','Real Betis':'Betis'},
 'liga-pt': {'CF Estrela Amadora':'Estrela','Estoril Praia':'Estoril','Sporting':'Sp Lisbon','Sporting Braga':'Sp Braga','Vitória SC':'Guimaraes'},
 'liga2': {'Albacete Balompié':'Albacete','CE Sabadell':'Sabadell','Celta Vigo B':'Celta B','Real Sociedad B':'Sociedad B','Sporting Gijón':'Sp Gijon'},
 'pl': {'Brighton & Hove Albion':'Brighton','Manchester City':'Man City','Manchester United':'Man United','Newcastle United':'Newcastle','Tottenham Hotspur':'Tottenham'},
 'serieb': {'Hellas Verona':'Verona','L.R. Vicenza':'Vicenza'},
 'super-league-gr': {'A.E. Kifisia FC':'Kifisia','AEK Athens':'AEK','Aris Thessaloniki':'Aris','Atromitos Athens':'Atromitos','Iraklis 1908':'Iraklis','Levadiakos':'Levadeiakos','Olympiacos':'Olympiakos'},
 'super-lig': {'Başakşehir FK':'Buyuksehyr','Göztepe':'Goztep','Kasımpaşa':'Kasimpasa','Yılport Samsunspor':'Samsunspor','Çaykur Rizespor':'Rizespor'},
}
# Kept separate from ALIASES: Paryaj spellings stay 1:1 per league (tested),
# legacy SportScore spellings are a second exact table for the same teams.
_LEGAL=re.compile(r"\b(fc|cf|afc|sc|ac|as|ss|us|rc|cd|ud|sk|fk|club|calcio)\b")
def norm(s):
    s="".join(c for c in unicodedata.normalize("NFKD",s or "") if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^a-z0-9 ]"," ",_LEGAL.sub(" ",s.lower())).split())
def resolve_team(league,name,known):
    """(canonical, method) or (None, reason). Exact only, never fuzzy."""
    target=ALIASES.get(league,{}).get(name) or LEGACY_ALIASES.get(league,{}).get(name)
    if target:
        return (target,"alias") if target in known else (None,f"alias target {target!r} not in {league} history")
    hits=[t for t in known if norm(t)==norm(name) and norm(name)]
    if len(hits)==1: return hits[0],"normalised-exact"
    return None,(f"ambiguous normalised name {name!r}: {hits}" if hits else f"unknown team {name!r} in {league}")
def _kickoff(m):
    try: return datetime.fromisoformat(str(m.get("kickoff_utc")).replace("Z","+00:00"))
    except ValueError: return None
def match_matches(matches,known_by_league,reference=None,tolerance=timedelta(hours=6)):
    accepted,rejected=[],[]
    for m in matches:
        lg=m.get("winala_league_id"); known=set(known_by_league.get(lg,()))
        def reject(r): rejected.append({**{k:m.get(k) for k in ("paryaj_event_id","winala_league_id","kickoff_utc","home_team","away_team")},"reason":r})
        if lg not in DIVISIONS: reject(f"uncovered league {lg!r}"); continue
        if not known: reject(f"no known history for {lg}"); continue
        k=_kickoff(m)
        if k is None or k.tzinfo is None: reject("unparseable or naive kickoff"); continue
        home,hm=resolve_team(lg,m.get("home_team",""),known)
        away,am=resolve_team(lg,m.get("away_team",""),known)
        if not home or not away: reject("; ".join(x for x in (hm if not home else "",am if not away else "") if x)); continue
        if home==away: reject("home and away resolve to same team"); continue
        if reference is not None:
            ok=any(r.get("winala_league_id")==lg and r.get("home")==home and r.get("away")==away
                   and _kickoff(r) and abs(_kickoff(r)-k)<=tolerance for r in reference)
            if not ok: reject("not in reference fixtures within tolerance"); continue
        accepted.append({**m,"winala_home":home,"winala_away":away,"match_methods":[hm,am],
                         "reference_validated":reference is not None})
    # A team cannot play twice the same UTC day: reject every match involved.
    seen=Counter((m["winala_league_id"],_kickoff(m).date(),t) for m in accepted for t in (m["winala_home"],m["winala_away"]))
    keep=[]
    for m in accepted:
        if any(seen[(m["winala_league_id"],_kickoff(m).date(),t)]>1 for t in (m["winala_home"],m["winala_away"])):
            rejected.append({**{k:m.get(k) for k in ("paryaj_event_id","winala_league_id","kickoff_utc","home_team","away_team")},"reason":"team appears twice same UTC day"})
        else: keep.append(m)
    return keep,rejected
