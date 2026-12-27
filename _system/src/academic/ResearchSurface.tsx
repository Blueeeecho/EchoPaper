import {memo} from 'react';

// A decorative wireframe, independent of the user's papers and measurements.
const samples = (n:number) => Array.from({length:n+1}, (_,i)=>i/n);
function point(u:number,v:number) {
 const peak = (x:number,y:number,width:number) => Math.exp(-((u-x)**2+(v-y)**2)/width);
 const z = 124*peak(.58,.45,.055)+48*peak(.2,.26,.04)-28*peak(.36,.73,.04);
 return (356*u+133*v-30).toFixed(1)+','+(144-58*u+126*v-z).toFixed(1);
}
const mesh = samples(27).map(t=>[
 samples(55).map(u=>point(u,t)).join(' '),
 samples(55).map(v=>point(t,v)).join(' '),
]);

export default memo(function ResearchSurface() {
 return <svg className="research-surface" aria-hidden="true" focusable="false" viewBox="0 0 400 240" fill="none">
  <g stroke="currentColor" strokeWidth=".8">
   <path d="M50 60H410M132 8V236M325 0V193M110 112H400" strokeDasharray="2 6" opacity=".4"/>
   <path d="M5 180Q180 146 292 49T451 0M136 248Q170 103 392 70" opacity=".28"/>
   {mesh.map(([row,column],i)=><g key={i}>
    <polyline points={row} opacity=".65"/>
    <polyline points={column} opacity=".45"/>
   </g>)}
  </g>
  <g fill="currentColor">
   <circle cx="132" cy="60" r="2.4"/><circle cx="325" cy="60" r="2.4"/>
   <circle cx="292" cy="49" r="2"/><circle cx="370" cy="20" r="1.8"/>
  </g>
 </svg>;
});
