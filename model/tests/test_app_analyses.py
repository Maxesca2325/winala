import unittest
from datetime import datetime, timedelta, timezone
from winala_model.app_analyses import analysis_payload, free_matches, open_picks, pick_result, settlement_plan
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
  # Legacy rows are no longer skipped (the 118-match backlog bug):
  # ss-/fd- settle from a real result, or void/refund after 7 days.
  old=dict(m,id="ss-9")
  self.assertEqual(len(settlement_plan([old],[],res,known,K+timedelta(days=8))["finished"]),1)
  self.assertEqual(len(settlement_plan([old],[],[],known,K+timedelta(days=8))["postponed"]),1)
  self.assertEqual(settlement_plan([old],[],[],known,K+timedelta(days=1))["waiting"],["ss-9"])
 def test_legacy_sportscore_alias_settles_real_score(self):
  # The exact match Maxime saw stuck: Tottenham-Fulham, 3 Dec 2026, 1-1.
  k=datetime(2026,12,3,20,tzinfo=UTC)
  m={"id":"ss-4274934","league_id":"pl","home_team":"Tottenham Hotspur","away_team":"Fulham","kickoff_time":k.isoformat(),"status":"SCHEDULED"}
  tr=[{"match_id":m["id"],"market":a,"predicted_pick":b,"result":None} for a,b in
      [("1X2","Tottenham Hotspur"),("BTTS","Non"),("Plus/Moins 2,5","Under"),("Score exact","1-1")]]
  res=[{"league":"pl","home":"Tottenham","away":"Fulham","kickoff":k,"home_goals":1,"away_goals":1}]
  plan=settlement_plan([m],tr,res,{"pl":{"Tottenham","Fulham"}},k+timedelta(days=14))
  self.assertEqual(plan["finished"][0]["score"],(1,1))
  self.assertEqual([x["result"] for x in plan["finished"][0]["picks"]],["LOSS","LOSS","WIN","WIN"])
  # An unresolvable name is never guessed: void/refund, no invented score.
  bad=dict(m,home_team="Équipe Inconnue")
  plan=settlement_plan([bad],tr,res,{"pl":{"Tottenham","Fulham"}},k+timedelta(days=14))
  self.assertEqual((plan["finished"],len(plan["postponed"])),([],1))
 def test_open_picks_service_read_chunked_not_capped_rpc(self):
  class DB:
   service="x"
   def __init__(self): self.calls=[]
   def get_service(self,path,params):
    self.calls.append((path,params)); return [{"match_id":"ss-1","market":"1X2","predicted_pick":"A","result":None}]
   def rpc_public(self,*a): raise AssertionError("capped public RPC must not be used")
  db=DB(); rows=open_picks(db,[f"ss-{i}" for i in range(250)])
  self.assertEqual(len(db.calls),3); self.assertEqual(len(rows),3)
  self.assertEqual(db.calls[0][1]["result"],"is.null")
  self.assertIn('"ss-0"',db.calls[0][1]["match_id"])
if __name__=="__main__": unittest.main()

class SettleOpenMatches(unittest.TestCase):
 def test_paginated_standalone_no_paryaj(self):
  # Settlement must drain a >1000 backlog and write real results on its
  # own, before/independently of any Paryaj read (2026-11 backlog bug).
  from unittest import mock
  from winala_model import app_analyses, daily_tickets
  now=datetime(2026,12,17,23,tzinfo=UTC); k=datetime(2026,12,3,20,tzinfo=UTC)
  filler=[{"id":f"ss-f{i}","league_id":"pl","home_team":"Fulham","away_team":"Tottenham Hotspur",
           "kickoff_time":now.isoformat(),"status":"SCHEDULED"} for i in range(1000)]
  old={"id":"ss-4274934","league_id":"pl","home_team":"Tottenham Hotspur","away_team":"Fulham",
       "kickoff_time":k.isoformat(),"status":"SCHEDULED"}
  gone=dict(old,id="fd-1",home_team="Équipe Inconnue")
  class DB:
   service="x"
   def __init__(self): self.rpcs=[]; self.patches=[]; self.offsets=[]
   def get_public(self,path,params):
    self.offsets.append(params["offset"]); return filler if params["offset"]==0 else [old,gone]
   def get_service(self,path,params):
    return [{"match_id":"ss-4274934","market":"Score exact","predicted_pick":"1-1","result":None}] \
        if "ss-4274934" in params["match_id"] else []
   def rpc(self,fn,args): self.rpcs.append((fn,args))
   def patch_match(self,mid,body): self.patches.append((mid,body["status"]))
  db=DB()
  res=[{"league":"pl","home":"Tottenham","away":"Fulham","kickoff":k,"home_goals":1,"away_goals":1}]
  with mock.patch.object(daily_tickets,"free_results",return_value=res):
   plan=app_analyses.settle_open_matches(db,now,known={"pl":{"Tottenham","Fulham"}})
  self.assertEqual(db.offsets,[0,1000])
  self.assertEqual([f["match"]["id"] for f in plan["finished"]],["ss-4274934"])
  self.assertEqual(db.rpcs,[("settle_prediction",{"p_match_id":"ss-4274934","p_market":"Score exact","p_result":"WIN"})])
  # Real score -> FINISHED; unresolvable old row -> POSTPONED/refund, never deleted.
  self.assertEqual(sorted(db.patches),[("fd-1","POSTPONED"),("ss-4274934","FINISHED")])
