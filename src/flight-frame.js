import {flightModel} from './flight-physics.js';
// Shared by the display loop and physical-course verification. Long frames are
// bounded so returning to a background tab never catches up minutes of flight.
export function boundedFrameTime(seconds) {
  // A gap beyond half a second is treated as suspension.
  return seconds>.5?0:Math.max(0,Math.min(.25,seconds));
}
export function advanceFlightFrame(state,frameDt,input,physics,mission) {
  const step=flightModel.fixedStep;
  if(state.paused || frameDt>.5){state.physicsAccumulator=0;return;}
  state.physicsAccumulator+=boundedFrameTime(frameDt);
  while(state.physicsAccumulator+1e-12>=step) {
    if(state.paused){state.physicsAccumulator=0;break;}
    physics(step,input);
    mission(step,input);
    state.physicsAccumulator=Math.max(0,state.physicsAccumulator-step);
  }
}
