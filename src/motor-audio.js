import {nextUniform} from './flight-environment.js';
// Existing synthetic rotor sound, with training assumptions for propagation.
const limit=(value,low,high)=>Math.max(low,Math.min(high,value));
export function motorAudioParameters(motors,maxThrustPerMotor,{distance=8.5,lateral=0,airspeed=0}={}) {
  const spin=motors.map(thrust=>Math.sqrt(limit(thrust/maxThrustPerMotor,0,1)));
  const average=spin.reduce((sum,value)=>sum+value,0)/spin.length;
  return {
    frequencies:spin.map(value=>70+330*value),
    // Roughly inverse distance, so the aircraft fades as it moves away.
    gain:limit(average*1.6,0,1)*limit(8.5/Math.max(distance,1),.2,2.2)*.09,
    delay:limit(distance/343,0,.5),
    noiseGain:.12+.02*limit(airspeed,0,8),
    cutoff:(700+2600*average)/(1+.025*Math.max(0,distance-8.5)),
    pan:limit(lateral/Math.max(distance,1),-.9,.9),
  };
}
export function createMotorAudio() {
  let context=null,master=null,filter=null,panner=null,delay=null,noiseLevel=null,voices=[];
  let noise=null;
  function start(seed) {
    if(context) {
      context.resume?.();
      noise.stop();
      startNoise(seed);
      return;
    }
    const Engine=window.AudioContext||window.webkitAudioContext;
    if(!Engine)return;
    context=new Engine();
    master=context.createGain();master.gain.value=0;
    filter=context.createBiquadFilter();filter.type='lowpass';
    panner=context.createStereoPanner();
    delay=context.createDelay(.5);
    filter.connect(master);master.connect(panner);panner.connect(delay);delay.connect(context.destination);
    voices=[0,1,2,3].map(()=>{
      const oscillator=context.createOscillator(),level=context.createGain();
      oscillator.type='sawtooth';level.gain.value=.25;
      oscillator.connect(level);level.connect(filter);oscillator.start();
      return oscillator;
    });
    noiseLevel=context.createGain();
    noiseLevel.gain.value=.12;
    noiseLevel.connect(filter);
    startNoise(seed);
  }
  function startNoise(seed) {
    const stream={rng:seed^0x41554449};
    const samples=context.sampleRate*2,buffer=context.createBuffer(1,samples,context.sampleRate),data=buffer.getChannelData(0);
    for(let i=0;i<samples;i++)data[i]=nextUniform(stream)*2-1;
    noise=context.createBufferSource();
    noise.buffer=buffer;noise.loop=true;
    noise.connect(noiseLevel);noise.start();
  }
  function update(parameters) {
    if(!context)return;
    const now=context.currentTime,smooth=.04;
    if(!parameters){master.gain.setTargetAtTime(0,now,.08);return;}
    delay.delayTime.setTargetAtTime(parameters.delay,now,smooth);
    noiseLevel.gain.setTargetAtTime(parameters.noiseGain,now,smooth);
    parameters.frequencies.forEach((frequency,index)=>voices[index].frequency.setTargetAtTime(frequency,now,smooth));
    master.gain.setTargetAtTime(parameters.gain,now,smooth);
    filter.frequency.setTargetAtTime(parameters.cutoff,now,smooth);
    panner.pan.setTargetAtTime(parameters.pan,now,smooth);
  }
  return {start,update};
}
