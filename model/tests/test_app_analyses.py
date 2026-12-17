import unittest
from datetime import datetime, timedelta, timezone
from winala_model.app_analyses import analysis_payload, free_matches, pick_result, settlement_plan
UTC=timezone.utc; K=datetime(2026,12,19,17,tzinfo=UTC)
def mk():
 return {"home":.5,"draw":.27,"away":.23,"btts":.55,"over15":.75,"over25":.52,"over35":.3,
 "top_scores":[{"score":"1-1","probability":.12},{"score":"2-1","probability":.1}],
 "exp_home":1.6,"exp_away":1.1}
def match(k=K,eid=123):
 keys=[("1x2:1",1.9),("1x2:x",3.4),("1x2:2",4.0),("dc:1x",1.25),("btts:yes",1.7),("goals:over_2.5",1.85),("corners:over",2.0)]
 return {"paryaj_event_id":eid,"display_id":440,"odds_read_at":K.isoformat(),"kickoff_utc":k.isoformat(),
 "winala_league_id":"seriea","home_team":"Milan AC","away_team":"Côme 1907","winala_home":"Milan","winala_away":"Como",
 "selections":[{"key":a,"selection_id":9000+i,"odds":o,"market_name":a,"line":None,"name":a} for i,(a,o) in enumerate(keys)]}
class T(unittest.TestCase):
 def test_payload_locked_paryaj_block(self):
  p=analysis_payload(match(),mk())
  self.assertEqual(p["match"]["id"],"paryaj-123"); self.assertEqual(p["match"]["league_name"],"Serie A")
  self.assertEqual(len(p["output"]["key_arguments"]),3); self.assertIsNone(p["output"]["value_bet"])
  sel=p["output"]["paryaj"]["selections"]
  self.assertEqual(len(sel),6)  # corners not computed by model, dropped
  self.assertEqual(sel[0]["selection_id"],9000); self.assertEqual(sel[0]["label"],"Victoire Milan AC")
  self.assertAlmostEqual(sel[0]["probability"],.5)
 def test_free_match_haiti_day(self):
  p=analysis_payload(match(),mk()); f=free_matches([p])
  self.assertEqual(f,[{"day":"2026-12-19","match_id":"paryaj-123"}])
 def test_pick_results(self):
  self.assertEqual(pick_result("1X2","Milan AC","Milan AC","Côme 1907",2,1),"WIN")
  self.assertEqual(pick_result("BTTS","Oui","a","b",2,0),"LOSS")
  self.assertEqual(pick_result("Score exact","2-1","a","b",2,1),"WIN")
 def test_settlement_exact_waiting_postponed(self):
  m={"id":"paryaj-123","league_id":"seriea","home_team":"Milan AC","away_team":"Côme 1907","kickoff_time":K.isoformat(),"status":"SCHEDULED"}
  tr=[{"match_id":"paryaj-123","market":"1X2","predicted_pick":"Milan AC","result":None}]
  res=[{"league":"seriea","home":"Milan","away":"Como","kickoff":K,"home_goals":2,"away_goals":1}]
  known={"seriea":{"Milan","Como"}}
  plan=settlement_plan([m],tr,res,known,K+timedelta(days=1))
  self.assertEqual(plan["finished"][0]["picks"][0]["result"],"WIN")
  self.assertEqual(settlement_plan([m],tr,[],known,K+timedelta(days=1))["waiting"],["paryaj-123"])
  self.assertEqual(len(settlement_plan([m],tr,[],known,K+timedelta(days=8))["postponed"]),1)
  old=dict(m,id="ss-9"); self.assertEqual(settlement_plan([old],[],res,known,K+timedelta(days=8))["postponed"],[])
if __name__=="__main__": unittest.main()
