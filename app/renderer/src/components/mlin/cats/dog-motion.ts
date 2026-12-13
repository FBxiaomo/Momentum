import { DOG_IDS, type DogId, type CatActivity, type PetGesture } from "./cat-state";

const anchors = {
  mugi: {eyeY:88,earX:52,earY:73,accX:140,accY:70},
  butter: {eyeY:92,earX:59,earY:73,accX:60,accY:76},
  mocha: {eyeY:93,earX:57,earY:72,accX:155,accY:102},
  sleet: {eyeY:92,earX:52,earY:73,accX:56,accY:72},
  peach: {eyeY:93,earX:56,earY:79,accX:145,accY:72},
};
type Mode = CatActivity | PetGesture;
const {sin, cos, PI, abs, max, min} = Math;
const clamp=(n:number,a=0,b=1)=>min(b,max(a,n));
const smooth=(n:number)=>{const x=clamp(n);return x*x*(3-2*x)};
const pulse=(t:number,a:number,b:number,c:number,d:number)=>smooth((t-a)/(b-a))*(1-smooth((t-c)/(d-c)));
const format=(n:number)=>Math.round(n*1000)/1000;
const translate=(x:number,y:number)=>'translate('+format(x)+' '+format(y)+') ';
const rotate=(a:number,x=0,y=0)=>'rotate('+format(a)+' '+x+' '+y+') ';
const scale=(x:number,y=x)=>'scale('+format(x)+' '+format(y)+') ';
const around=(x:number,y:number,transform:string)=>translate(x,y)+transform+translate(-x,-y);
const samples:Partial<Record<Mode,number>>={sniff:1.33,wave:.82,pet:1.1,fetch:1.76,shake:.89,howl:1.36,snack:1.92,peek:1.51,sneeze:1.32,kiss:1.41,dance:1.24,nap:2.1,done:.52,replying:.76};
const targets = ["x","y","tilt","stretch","zoom","eyeX","eyeY","blink","happy","doze","wink","shock","flapL","flapR","nose","noseX","noseY","lips","pant","O","shut","duck","bob","hat","pawL","pawR","pawLX","pawRX","pawLY","pawRY","pawLA","pawRA","heart","tinyHeart","zz","littleZ","ball","ballX","ballY","ballAngle","bone","boneX","boneY","boneAngle","twinkle","tiny","ping","whoosh","puzzle","drop","soundA","soundB","whiff"] as const;
type Pose = Record<typeof targets[number],number>;
export function createDogPainter(svg: SVGSVGElement, id: DogId){
  const i = DOG_IDS.indexOf(id), rig = anchors[id];
  const speed=[1.12,.95,1.02,.9,1.18][i]!,floppy=i===1||i===2;
  const part=Object.fromEntries(Array.from(svg.querySelectorAll('g[class]')).map(el=>[el.getAttribute('class')!,el]));
  const eyes=['leftEye','rightEye'].map(key=>['open','joy','doze','shock'].map(name=>part[key]!.querySelector('.'+name)!));
  const set=(el:Element,key:string,value:number|string)=>{if(el.getAttribute(key)!==String(value))el.setAttribute(key,String(value))};
  const transform=(key:string,v:string)=>set(part[key]!,'transform',v);
  const alpha=(key:string|Element,v:number)=>set(typeof key==='string'?part[key]!:key,'opacity',format(clamp(v)));
  let lookX=0,lookY=0;
  const pos={} as Pose,vel={} as Pose;
  for(const key of targets)pos[key]=vel[key]=0;
  function pose(t:number,at:number,still:boolean,mode:Mode){
    const s=t*speed,f=(a:number,b:number,c:number,d:number)=>pulse(at,a,b,c,d),breath=sin(s*2.24);
    const beat=at*2*PI,glance=s%9.9,flutter=s%5.92;
    const gaze=abs(lookX)+abs(lookY)>.04;
    const rest=gaze?0:pulse(glance,2.05,2.42,3.4,3.83)-.86*pulse(glance,5.7,6,6.9,7.4);
    const p={x:lookX*1.5,y:-1.2*breath,tilt:1.5*sin(s*1.65)+lookX*3,stretch:.009*breath,
      eyeX:lookX*3.9,eyeY:lookY*2.2,noseX:lookX*2.1,noseY:lookY*1.25+.48*breath,
      blink:pulse(flutter,1.82,1.88,1.93,2.06)+pulse(flutter,4.67,4.74,4.8,4.94)+pulse(flutter,5,5.07,5.12,5.23),
      flapL:pulse(s%6.4,2.35,2.47,2.51,2.85)*8,flapR:pulse(s%6.4,2.46,2.55,2.62,2.9)*3,
      pant:.085*sin(s*5.2),hat:sin(s*2.3)*1.6,bob:cos(s*2.7)*.5} as Pose;
    switch(mode){
      case 'idle':{
        p.eyeX+=rest*3;p.tilt+=rest*3;p.noseX+=rest;
        const habit=pulse(glance,4.15,4.54,5.4,5.9);
        if(i===0){p.nose=.07*habit*(1+sin(s*14));p.hat+=habit*9*sin(s*7)}
        if(i===1){p.tilt+=habit*6;p.bob-=habit*(2+2*sin(s*9));p.flapR+=8*habit}
        if(i===2){p.eyeY-=2*habit;p.y+=3*habit;p.flapL+=8*habit;p.flapR+=8*habit}
        if(i===3){p.tilt-=habit*7;p.eyeX+=3*habit;p.shock=habit;p.pant+=.25*habit}
        if(i===4){p.flapL+=habit*9*cos(s*8);p.flapR-=habit*8*cos(s*8);p.wink=habit}
        break;
      }
      case 'listening':
        p.tilt+=[9,-10,8,-11,10][i]!+2*sin(s*2.8);p.y-=4;p.eyeY-=1.8;p.flapL+=floppy?14:-5;p.flapR+=floppy?6:5;
        p.ping=f(0,.18,.58,.96);p.shut=.9;break;
      case 'thinking':
        p.tilt+=6*sin(at*2.26);p.eyeX+=4.5*sin(at*2.26);p.eyeY-=3;p.puzzle=1;p.shut=1;
        p.pawR=1;p.pawRX=130;p.pawRY=148+sin(at*5)*2;p.pawRA=18;p.flapL+=6;break;
      case 'replying':
        p.tilt+=4*sin(at*4);p.y+=2.6*sin(at*7);p.lips=.22+.75*abs(sin(at*9+sin(4*at)));
        p.soundB=.85*abs(sin(at*5));p.flapR+=5*abs(sin(at*5));break;
      case 'done':{
        const hop=f(.1,.35,.43,.7),land=f(.52,.72,.74,1.03);
        p.y-=10*hop;p.stretch+=.045*hop-.082*land;p.happy=1;p.lips=.9;p.twinkle=p.tiny=f(.1,.3,1.38,2.08);
        p.flapL+=13*land;p.flapR+=13*land;p.bob-=3*hop;break;
      }
      case 'error':
        p.shock=1;p.shut=1;p.drop=1;p.y+=4;p.tilt=7;p.x+=6*sin(at*22)*Math.exp(-at*3);p.flapR+=7;p.flapL+=8;break;
      case 'stopped':
        p.y=5;p.stretch=-.046;p.shut=1;p.flapL=p.flapR=6;p.doze=f(0,.14,.6,1.08);p.tilt=-3;break;
      case 'sniff':{
        const a=f(0,.4,2.06,2.56),n=(.5+.5*cos(beat*2.2))**2;
        p.zoom=.062*a;p.nose=(.09+.17*n)*a;p.noseY+=a*(3+2*n);p.noseX+=sin(beat)*2*a;
        p.tilt+=5*a*sin(beat*.73);p.y+=a*2*n;p.shut=a;p.eyeY+=2*a;p.whiff=n*a;p.hat+=a*8*sin(beat*2.2);break;
      }
      case 'wave':{
        const a=f(0,.38,1.99,2.42),w=sin(beat*1.65);
        p.pawR=a;p.pawRX=157+11*w;p.pawRY=125+4*cos(beat*3.3);p.pawRA=13+w*30;p.twinkle=a;
        p.tilt-=a*8;p.x-=5*a;p.wink=a;p.lips=.74*a;p.flapR+=w*7*a;break;
      }
      case 'pet':{
        const a=f(0,.34,2.04,2.49),w=sin(beat*.86);
        p.happy=p.heart=a;p.tilt+=w*a*11;p.x+=w*6*a;p.y+=a*(5+3*cos(beat*1.72));p.stretch-=a*.06;
        p.flapL+=a*(11+5*w);p.flapR+=a*(10-5*w);p.hat-=12*a*w;p.pant+=a*.15;break;
      }
      case 'fetch':{
        const a=f(0,.26,2.72,3.15),leap=f(.63,.94,1.13,1.48),crouch=f(.19,.52,.65,.84)+f(1.17,1.45,1.54,1.89);
        const u=smooth((at-.17)/1.07),catching=smooth((at-.98)/.32),exit=smooth((at-2.53)/.65);
        p.ball=a;p.ballX=24+76*u+62*exit;p.ballY=150-83*sin(PI*u)-12*leap-24*sin(PI*exit)+7*exit;
        p.ballAngle=330*u+153*exit;p.y-=leap*8;p.y+=6*crouch;p.stretch+=leap*.048-.083*crouch;
        p.x-=leap*9;p.tilt+=a*(1-catching)*-10;p.eyeX-=(1-u)*6*a;p.eyeY-=a*4*sin(PI*u);p.shock=a*(1-catching);
        p.happy=catching*a;p.lips=leap;p.flapR+=13*leap;p.flapL+=13*leap;p.twinkle=f(1.11,1.36,1.82,2.2);p.shut=catching*a;
        break;
      }
      case 'shake':{
        const a=f(.04,.34,1.46,2.06),w=sin(beat*2.64),lag=cos(beat*2.64);
        p.x+=11*w*a;p.tilt+=a*w*14;p.noseX-=a*lag*8;p.eyeX+=4*a*w;p.doze=a;p.hat+=a*lag*15;
        p.flapL+=a*(10+18*lag);p.flapR+=a*(10-18*lag);p.whoosh=a;p.pant+=a*w*.45;break;
      }
      case 'howl':{
        const a=f(.17,.66,2.09,2.74),w=sin(beat*3.4);
        p.y-=a*5;p.zoom=.032*a;p.noseY-=7*a;p.eyeY-=a*5;p.tilt-=a*(7+2*w);p.doze=a;p.O=a;
        p.soundA=p.soundB=a*(.68+.32*w);p.flapR+=a*12;p.flapL+=a*12;p.pant+=.3*a*w;break;
      }
      case 'snack':{
        const a=f(.05,.47,2.54,3.04),bite=f(.34,.62,2.29,2.74),w=sin(beat*2.6);
        p.bone=a;p.boneX=100+4.8*sin(beat*.85);p.boneY=178-47*bite+2*w;p.boneAngle=8*sin(beat*.85);
        p.eyeY+=2.7*a;p.y+=(5-2*w)*bite;p.noseY-=2*bite;p.shut=a;p.happy=bite;p.tiny=bite;
        p.stretch+=.024*w*bite;p.flapL+=4*w*bite;p.flapR+=4*w*bite;break;
      }
      case 'peek':{
        const a=f(0,.4,2.51,3.05),open=f(.6,.94,1.59,1.94),reveal=f(2.1,2.4,2.84,3.12);
        p.pawL=p.pawR=a;p.pawLX=79-14*reveal;p.pawRX=121+16*open+15*reveal;
        p.pawLY=rig.eyeY+7+reveal*40;p.pawRY=rig.eyeY+6+open*35+reveal*44;p.pawLA=-13;p.pawRA=13;
        p.shut=a;p.y+=5*a;p.tilt+=open*5;p.wink=0;p.doze=a*(1-open)*(1-reveal);p.eyeX+=3*open;p.tiny=reveal;break;
      }
      case 'sneeze':{
        const inhale=f(0,.86,1.01,1.23),blow=f(1,1.18,1.37,1.82),after=f(1.3,1.5,1.65,2.1);
        p.y+=14*blow-7*inhale-4*after;p.tilt+=-8*inhale+10*blow;p.nose=.16*inhale+.1*blow;p.doze=blow;
        p.O=inhale;p.lips=blow;p.stretch+=.047*inhale-.125*blow;p.flapL+=16*blow;p.flapR+=16*blow;
        p.whoosh=blow;p.shock=after;p.bob-=8*after;p.hat+=15*after;p.drop=f(1.16,1.32,1.68,2.14);break;
      }
      case 'kiss':{
        const a=f(0,.34,1.76,2.29),smack=f(.36,.69,.85,1.32);
        p.O=a;p.wink=a;p.tilt-=8*a;p.zoom=smack*.07;p.heart=f(.48,.8,1.87,2.28);p.tinyHeart=f(.76,1.04,1.72,2.12);p.hat+=8*smack;break;
      }
      case 'dance':{
        const a=f(0,.25,2.97,3.48),w=sin(beat*1.13),h=cos(beat*2.26);
        p.x+=11*w*a;p.tilt+=12*a*sin(beat*1.13-.48);p.y+=a*(h*7-1);p.stretch-=a*h*.061;
        p.happy=a;p.lips=.8*a;p.pawL=p.pawR=a;p.pawLX=61+11*w;p.pawRX=139+11*w;
        p.pawLY=140+13*w;p.pawRY=140-13*w;p.pawLA=25*w;p.pawRA=25*w;p.twinkle=a*max(0,w);p.tiny=a*max(0,-w);
        p.flapL+=a*(6+9*h);p.flapR+=a*(7+10*h);p.hat+=12*a*w;p.bob-=a*3*(1+h);break;
      }
      case 'nap':{
        const a=f(0,.9,4.1,4.91);
        p.doze=f(0,.54,4.16,4.67);p.tilt+=a*(6+1.5*sin(beat*.42));p.y+=a*(13+2*sin(beat*.5));p.stretch-=.105*a;
        p.shut=a;p.flapL+=10*a;p.flapR+=10*a;p.zz=p.littleZ=f(.66,1.14,3.91,4.29);p.pawL=p.pawR=a;
        p.pawLX=69;p.pawRX=131;p.pawLY=160;p.pawRY=163;p.pawLA=-11;p.pawRA=9;p.hat+=6*a;break;
      }
    }
    if(still)p.blink=0;
    return p;
  }
  function paint(p:Pose,at:number,mode:Mode){
    transform('bounce',translate(p.x,p.y)+around(100,115,scale(1+p.zoom-p.stretch*.57,1+p.zoom+p.stretch)));
    transform('head',rotate(p.tilt,100,109));
    const earGain=i===2?-.56:floppy?-.81:i===4 ? .41:.59;
    transform('earA',rotate(-p.flapL*earGain,rig.earX,rig.earY));
    transform('earB',rotate(p.flapR*earGain,200-rig.earX,rig.earY));
    transform('extra',(i===2?rotate(p.flapR*earGain,200-rig.earX,rig.earY):i===1?rotate(-p.flapL*earGain,rig.earX,rig.earY):'')+translate(0,p.bob*.15)+rotate(p.hat*.24,rig.accX,rig.accY));
    transform('gaze',translate(p.eyeX,p.eyeY));transform('brows',translate(p.eyeX*.34,p.eyeY*.65-p.shock*2-p.happy*1.6));
    transform('nose',translate(p.noseX,p.noseY)+scale(1+p.nose,1+p.nose*.75));
    const mouth=max(p.lips,p.O,p.shut);
    const lipMode=mouth<.135?'relax':mouth===p.shut?'line':mouth===p.O?'round':'bark';
    const opening=lipMode==='bark'||lipMode==='round' ? .25+.75*mouth:1;
    transform('lips',translate(p.noseX*.58,p.noseY*.65+(lipMode==='line'?3+12*p.nose:lipMode==='round'?4:lipMode==='bark'?3:0))+scale(1,opening*(1+p.pant*.86)));
    for(const key of ['relax','bark','round','line'])alpha(key,key===lipMode?1:0);
    for(const [j,[open,joy,doze,shock]] of eyes.entries()){
      const happy=clamp(p.happy+(j?p.wink:0)),sleep=clamp(max(p.doze,p.blink)*(1-happy));
      const rest=clamp(1-happy-sleep);
      alpha(open!,rest*(1-p.shock));alpha(joy!,happy);alpha(doze!,sleep);alpha(shock!,rest*p.shock);
      set(open!,'transform',scale(1,.18+.82*rest));
    }
    const place=(key:string,opacity:number,x:number,y:number,angle=0,k=1)=>{
      alpha(key,opacity);
      if(opacity>.0004)transform(key,translate(x,y)+rotate(angle)+scale((.55+.45*clamp(opacity))*k));
    };
    for(const side of ['L','R'] as const){
      const a=p['paw'+side as keyof Pose];
      place(side==='L'?'pawA':'pawB',a,p['paw'+side+'X' as keyof Pose],p['paw'+side+'Y' as keyof Pose]+(1-a)*25,p['paw'+side+'A' as keyof Pose],mode==='peek'?1.17:1);
    }
    place('heart',p.heart,158+sin(at*4)*4,38-8*at,14);
    place('tinyHeart',p.tinyHeart,171,73-12*at,16,.68);
    place('zz',p.zz,139+at*3,58-8*at,9,1.12);place('littleZ',p.littleZ,132+at*3,72-7*at,-6,.7);
    place('ball',p.ball,p.ballX,p.ballY,p.ballAngle);
    place('bone',p.bone,p.boneX,p.boneY,p.boneAngle);
    place('twinkle',p.twinkle,23,63+3*sin(at*6),at*39,1.24);
    place('tiny',p.tiny,179,66+3*cos(at*5),-at*48,1.18);
    place('ping',p.ping,23,57,-34);
    place('whoosh',p.whoosh,184,102+3*sin(at*8),172);
    place('puzzle',p.puzzle,175,43+3*sin(at*3.5),12);
    place('drop',p.drop,181,91+4*sin(at*5),-15);
    place('soundA',p.soundA,23,140,162,.93);
    place('soundB',p.soundB,177,140,18,.95);
    place('whiff',p.whiff,107+p.noseX,163+at*4,172,1.1);
  }
  const rates:Partial<Pose>={blink:100,flapL:18,flapR:16,hat:17,bob:21,nose:38,eyeX:33,eyeY:33,tilt:20,ballX:63,ballY:63,ballAngle:55,heart:32};
  return (mode: Mode, clock:number, age:number, dt:number, snap:boolean, still:boolean, look:[number,number])=>{
    lookX=clamp(look[0],-1,1);
    lookY=clamp(look[1],-1,1);
    const at=still?(samples[mode]??.85):age;
    const aim=pose(still?0:clock,at,still,mode);
    for(const key of targets){
      const target=aim[key]??0;
      const prop=/^(paw[LR]|ball|bone)(X|Y|A|Angle)$/.test(key);
      const visibility=key.slice(0,4);
      if(prop&&aim[key]===undefined)continue;
      if(snap||still||(prop&&pos[visibility as keyof Pose]<.04)){pos[key]=target;vel[key]=0;continue}
      const w=rates[key]??27,delta=pos[key]-target,v=vel[key]+w*delta,decay=Math.exp(-w*dt);
      pos[key]=target+(delta+dt*v)*decay;
      vel[key]=(vel[key]-dt*w*v)*decay;
    }
    paint(pos,at,mode);
  }
}
