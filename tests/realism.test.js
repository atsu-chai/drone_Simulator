import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createFlightState,landedAt} from '../src/session-rules.js';
import {createFlightPhysics,flightModel,integrateAttitude,stepWake} from '../src/flight-physics.js';
import {estimateFlight,createEnvironment,stepEnvironment} from '../src/flight-environment.js';
import {advanceFlightFrame} from '../src/flight-frame.js';
import {evaluateFlightSafety} from '../src/flight-safety.js';
import {createExam,tickExam,examResult} from '../src/exam-flow.js';
import {examPaper} from '../src/exam-ui.js';
import {createDemonstration} from '../src/demonstration.js';
import {motorAudioParameters} from '../src/motor-audio.js';

const dt=flightModel.fixedStep,neutral={throttle:0,forward:0,strafe:0,yaw:0};
function flight(initial={},preset='calm') {
  const state=createFlightState('square',{preset,seed:7,windFromDeg:90});
  Object.assign(state,{phase:'squareLanding',running:true,hasTakenOff:true});
  Object.assign(state.drone,{y:.002,vy:-.5,motors:Array(4).fill(2.82)},initial);
  const step=createFlightPhysics({state,trainingNow:()=>state.simulationTime*1000,
    clamp:(x,a,b)=>Math.min(b,Math.max(a,x)),targetAltitude:()=>3.5,currentNavigationTarget:()=>null});
  return {state,d:state.drone,step};
}
function result(state) {
  const exam=createExam({flightOnly:'square'}),p=exam.practical;
  p.step=p.plan.length-1;
  p.calls[p.step+':land']=true;
  return tickExam(exam,dt,state);
}

test('normal landings, minor skids and hard but recoverable impacts stay upright',()=>{
  for(const initial of [{},{vx:.95,vy:-1.6},{vx:2.38},{roll:23*Math.PI/180},{vy:-2.95}]) {
    const {state,d,step}=flight(initial);
    step(dt,neutral);
    assert.equal(state.touchdowns.length,1);
    assert.ok(!d.failure);
    assert.ok(!evaluateFlightSafety(state,dt).some(e=>e.fatal));
    assert.ok(d.motors.every(t=>t>0));
  }
});

for(const [cause,initial,tip] of [
  ['tilt-over',{pitch:.46},true],['slide-over',{vx:2.45},true],
  ['hard-impact',{vy:-3.1},false],['prop-strike',{roll:.8,y:.03},false],
])test(cause+' locks the aircraft until reset and scores one contact',()=>{
  const {state,d,step}=flight(initial);
  step(dt,neutral);
  assert.equal(d.failure,cause);
  assert.deepEqual(d.motors,[0,0,0,0]);
  assert.equal(d.thrustNewtons,0);
  assert.ok(Math.hypot(d.pitch,d.roll)>1.5);
  const resting=structuredClone(d);
  for(let i=0;i<240;i++) {
    state.running=i>=120;
    step(dt,{...neutral,throttle:1});
  }
  assert.deepEqual(d,resting);
  assert.equal(state.touchdowns.length,1);
  assert.equal(landedAt(state,d),false);
  assert.deepEqual(evaluateFlightSafety(state,dt).map(e=>e.type),[cause]);
  const exam=result(state),r=examResult(exam);
  assert.equal(exam.stage,'result');
  assert.equal(r.meetsReference,false);
  assert.equal(r.fatal,!tip);
  assert.equal(r.deduction,tip?5:0);
  assert.equal(r.rows.length,1);
  assert.match(examPaper(exam),/横滑り|傾いた|プロペラが地面|降下速度が大きく/);
  Object.assign(state,createFlightState('square'),{running:true,phase:'takeoff'});
  for(let i=0;i<120;i++)step(dt,{...neutral,throttle:1});
  assert.ok(state.drone.y>.5);
});

test('a cone contact takes precedence over simultaneous ground damage',()=>{
  const {state,step}=flight({x:6.5,z:0,vy:-4});
  step(dt,neutral);
  assert.deepEqual(evaluateFlightSafety(state,dt).map(e=>e.type),['cone-collision']);
  assert.deepEqual(examResult(result(state)).rows.map(e=>e.detail),['コーンとの接触']);
});

test('lagged estimates replay without consuming the weather stream',()=>{
  const sample=seed=>{
    const env=createEnvironment({seed,preset:'light'}),d=createFlightState().drone;
    estimateFlight(env,d,dt);
    d.vx=1;
    const e=estimateFlight(env,d,dt);
    assert.ok(e.vx>0&&e.vx<.3);
    assert.ok(Math.abs(e.yaw)>0&&Math.abs(e.yaw)<.05);
    assert.notEqual(e.rollRate,d.rollRate);
    const clean=createEnvironment({seed,preset:'light'});
    for(let i=0;i<120;i++) {
      estimateFlight(env,d,dt);
      assert.deepEqual(stepEnvironment(env,dt,3),stepEnvironment(clean,dt,3));
    }
    return e;
  };
  assert.deepEqual(sample(7),sample(7));
  assert.notDeepEqual(sample(7),sample(8));
});

test('60 second hands-off hover remains bounded in every wind preset',()=>{
  for(const preset of ['calm','light','moderate','limit']) {
    const {d,step}=flight({y:3.5,z:0,vy:0},preset);
    for(let i=0;i<7200;i++) {
      step(dt,neutral);
      assert.ok(Math.hypot(d.x,d.z)<1 && Math.abs(d.y-3.5)<.2);
      assert.ok(Math.hypot(d.vx,d.vz)<.7);
    }
  }
});

test('wake builds in fast vertical descent, disturbs attitude and decays in crossflow',()=>{
  const falling=flight({y:3.5,vy:-4}),normal=flight({y:3.5,vy:0});
  const input={...neutral,throttle:-1};
  for(let i=0;i<24;i++)falling.step(dt,input);
  const d=falling.d;
  assert.ok(d.wake>.6 && d.vy< -2.85);
  assert.ok(Math.hypot(d.rollRate,d.pitchRate)>.005);
  let wake=d.wake;
  for(let i=0;i<120;i++)wake=stepWake(wake,4,3,dt);
  assert.ok(wake<.025);
  for(let i=0;i<360;i++){
    normal.step(dt,input);
    assert.ok(normal.d.wake<.06 && !normal.d.failure);
  }
  assert.equal(normal.d.y,0);
});

test('body yaw rotates a tilted aircraft around its thrust axis',()=>{
  const d={roll:0,pitch:.4,yaw:0,rollRate:0,pitchRate:0,yawRate:Math.PI/2};
  for(let i=0;i<120;i++)integrateAttitude(d,dt);
  assert.ok(Math.abs(d.pitch)<1e-10 && Math.abs(d.roll-.4)<1e-10);
  assert.ok(Math.abs(d.yaw-Math.PI/2)<1e-10);
});

test('5/10/30/60 fps share the same trajectory and no backlog after suspension',()=>{
  function run(fps) {
    const {state,d,step}=flight({y:3.5,vy:0});
    let ticks=0;
    const frame=seconds=>advanceFlightFrame(state,seconds,neutral,step,()=>ticks++);
    for(let i=0;i<fps*3;i++)frame(1/fps);
    assert.equal(ticks,360);
    assert.ok(Math.abs(state.simulationTime-3)<1e-10);
    frame(60);assert.equal(ticks,360);
    frame(dt);assert.equal(ticks,361);
    frame(.4);assert.equal(ticks,391);
    return d;
  }
  const reference=run(60);
  for(const fps of [5,10,30])assert.deepEqual(run(fps),reference);
});

test('demonstration banks both ways, and sound delay and attenuation grow with distance',()=>{
  const demo=createDemonstration('eight');
  const bank=demo.steps.filter(s=>s.arc).map(s=>demo.sample(s.start+4).roll);
  assert.ok(bank[0]*bank[1]<0);
  assert.equal(demo.sample(0).roll,0);
  const audio=(distance,airspeed)=>motorAudioParameters([2,2,2,2],5.6,{distance,airspeed});
  const near=audio(8,0),far=audio(25,4);
  assert.ok(near.delay<far.delay && near.cutoff>far.cutoff && near.noiseGain<far.noiseGain);
});
