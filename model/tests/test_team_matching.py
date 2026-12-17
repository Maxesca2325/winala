"""Step 3 matching tests. No network; names are real ones read 2026-12-17."""
import sys, unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from winala_model.team_matching import ALIASES, match_matches, resolve_team  # noqa: E402
KNOWN={"pl":{"Arsenal","Man City","Hull","Nott'm Forest"},
 "liga2":{"Sociedad B","Eibar"},"super-lig":{"Goztep","Buyuksehyr"},
 "serieb":{"Avellino","Pisa"}}
def m(lg,h,a,k="2026-12-19T15:00:00+00:00",i=1):
    return {"paryaj_event_id":i,"winala_league_id":lg,"kickoff_utc":k,"home_team":h,"away_team":a}
class T(unittest.TestCase):
    def test_verified_french_and_odd_spellings(self):
        acc,rej=match_matches([m("pl","Manchester City FC","Hull City"),
            m("super-lig","Goztepe SK","Istanbul Basaksehir FK",i=2)],KNOWN)
        self.assertEqual((len(acc),rej),(2,[]))
        self.assertEqual((acc[0]["winala_home"],acc[1]["winala_away"]),("Man City","Buyuksehyr"))
    def test_reserve_team_never_collapsed(self):
        acc,_=match_matches([m("liga2","Real Sociedad San Sebastian B","SD Eibar")],KNOWN)
        self.assertEqual(acc[0]["winala_home"],"Sociedad B")
    def test_unknown_and_fuzzy_rejected_with_reason(self):
        acc,rej=match_matches([m("pl","Arsenaal FC","Hull City")],KNOWN)
        self.assertEqual(acc,[]); self.assertIn("unknown team",rej[0]["reason"])
    def test_wrong_league_rejected(self):
        acc,rej=match_matches([m("liga2","Arsenal FC","SD Eibar")],KNOWN)
        self.assertEqual(acc,[])
    def test_normalised_exact_only_for_unseen_plain_name(self):
        self.assertEqual(resolve_team("serieb","Avellino",KNOWN["serieb"]),("Avellino","normalised-exact"))
    def test_same_team_twice_same_day_rejects_both(self):
        acc,rej=match_matches([m("pl","Arsenal FC","Hull City",i=1),
            m("pl","Manchester City FC","Arsenal FC","2026-12-19T20:00:00+00:00",2)],KNOWN)
        self.assertEqual((acc,len(rej)),([],2))
    def test_reference_date_time_validation(self):
        ref=[{"winala_league_id":"pl","home":"Arsenal","away":"Hull","kickoff_utc":"2026-12-19T15:00:00+00:00"}]
        self.assertEqual(len(match_matches([m("pl","Arsenal FC","Hull City")],KNOWN,ref)[0]),1)
        acc,rej=match_matches([m("pl","Arsenal FC","Hull City","2026-12-21T15:00:00+00:00")],KNOWN,ref)
        self.assertEqual(acc,[]); self.assertIn("reference",rej[0]["reason"])
    def test_alias_table_is_one_to_one_per_league(self):
        for lg,table in ALIASES.items():
            self.assertEqual(len(set(table.values())),len(table),lg)
if __name__=="__main__": unittest.main()
