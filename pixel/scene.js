// =====================================================================
//  SZENE · the elaborate 3D view (WebGL2 rasteriser). lights.html uses it only when "Szene" is chosen;
//  the simple raymarched view stays the default for real gigs.
//  Forest clearing with the DJ booth, crowd, wet ground, cloudy night sky. Every lamp casts shadows and lights the haze.
//  Textures and models: CC0, see scene/CREDITS.txt
// =====================================================================
const SCENE_ROOM = { c: [0, 2.6], rx: 8.7, rz: 9.0 };          // the camera stays inside this ellipse, the forest starts right behind it

function createScene(canvas, base, onProgress = () => {}) {
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false });
  if (!gl) throw new Error('WebGL2 fehlt');
  if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('HDR-Bilder werden nicht unterstützt');
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic'), timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const MS = Math.min(4, Math.max(...gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES), 0));
  const SH = 1024, F = 1.2;                                     // shadow map size, focal length (screen height = 1)

  // ---------------------------------------------------------------- small maths
  let seed = 11; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }, R = (a, b) => a + (b - a) * rnd();
  const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k], sub = (a, b) => add(a, b, -1);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], len = a => Math.hypot(a[0], a[1], a[2]);
  const nrm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const crs = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const mix = (a, b, t) => [0, 1, 2].map(i => a[i] + (b[i] - a[i]) * t);
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o; };
  const persp = (fy, fx, n, f) => new Float32Array([fx, 0, 0, 0, 0, fy, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0]);
  const look = (p, r, u, f) => new Float32Array([r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, p), -dot(u, p), dot(f, p), 1]);
  const roomE = (x, z) => Math.hypot((x - SCENE_ROOM.c[0]) / SCENE_ROOM.rx, (z - SCENE_ROOM.c[1]) / SCENE_ROOM.rz);
  const ground = (x, z) => { const e = roomE(x, z), k = smooth(1.02, 1.9, e); return k * (.55 + .35 * Math.sin(x * .41 + 1) * Math.sin(z * .37) + .18 * Math.sin(x * 1.1) * Math.cos(z * .93) + Math.min(2.4, Math.max(0, e - 1.5)) * 1.1); };

  // ---------------------------------------------------------------- shaders
  const LIGHTS = `
#define PI 3.14159265
uniform int uN; uniform vec3 uA[6],uB[6],uDir[6],uCol[6]; uniform mat4 uLM[6]; uniform highp sampler2DArrayShadow uSh;
uniform vec3 uEye,uMoon,uMoonF,uMoonC,uSkyC,uGndC,uFog; uniform float uFogD; uniform vec3 uFireP,uFireC,uAmbL;
float shad(int i, vec3 p, float soft){
  vec4 q=uLM[i]*vec4(p,1.); if(q.w<.06) return 1.;
  vec3 s=q.xyz/q.w*.5+.5; vec2 e=abs(s.xy-.5); float ed=1.-smoothstep(.44,.5,max(e.x,e.y)); if(ed<=0.) return 1.;
  float z=s.z-.00012;
  if(soft<=0.) return mix(1.,texture(uSh,vec4(s.xy,float(i),z)),ed);
  float r=soft/1024., v=0.;
  v+=texture(uSh,vec4(s.xy+vec2(0.,1.)*r,float(i),z)); v+=texture(uSh,vec4(s.xy+vec2(-.87,-.5)*r,float(i),z)); v+=texture(uSh,vec4(s.xy+vec2(.87,-.5)*r,float(i),z));
  return mix(1.,v*.3333,ed);
}
vec3 fogged(vec3 c, vec3 p){ vec3 d=p-uEye; float t=length(d); float g=pow(max(dot(normalize(d*vec3(1.,.35,1.)),uMoonF),0.),6.); return mix(uFog*(1.+3.2*g), c, exp(-t*uFogD)); }`;
  const LIT = `
vec3 lit(vec3 p, vec3 n, vec3 v, vec3 alb, float rough, float f0, float wrap, float ao){
  vec3 acc=alb*(mix(uGndC,uSkyC,n.y*.5+.5)*ao+uMoonC*max(dot(n,uMoon),0.)*ao), R=reflect(-v,n);
  { vec3 nx=dFdx(n), ny=dFdy(n); rough=min(1.,sqrt(rough*rough+min(.6*(dot(nx,nx)+dot(ny,ny)),.25))); }
  float a2=max(rough*rough,.002); a2*=a2;
  { vec3 l=uFireP-p; float d2=dot(l,l), hd=length(l.xz); l*=inversesqrt(d2); float w=max((dot(n,l)+wrap)/(1.+wrap),0.)/(d2+.2)*smoothstep(-.12,.25,hd-.3-1.05*max(.93-p.y,0.)); acc+=uFireC*w*(alb+f0*.6*pow(max(dot(R,l),0.),12.)); }
  { vec3 l=vec3(-5.1,2.42,1.0)-p; float d2=dot(l,l); l*=inversesqrt(d2); acc+=vec3(.62,.27,.075)*max((dot(n,l)*.8+.2+wrap)/(1.+wrap),0.)/(d2+.5)*(alb+f0*pow(max(dot(R,l),0.),10.)); }      // the warm bulbs over the bar
  { vec3 l=vec3(0.,.6,1.4)-p; acc+=alb*uAmbL*.75*(.55+.45*dot(n,normalize(l+vec3(0.,1.2,0.))))*ao/(1.+.22*dot(l,l)); }                                      // light thrown back by the ground and the people
  for(int i=0;i<6;i++){
    if(i>=uN) break; vec3 c=uCol[i]; if(max(c.r,max(c.g,c.b))<.003) continue;
    vec3 L0=uA[i]-p, Ld=uB[i]-uA[i], C=L0+Ld*.5; float ln=length(Ld), dif=0., q2=dot(C,C); if(max(c.r,max(c.g,c.b))*ln<.004*q2||dot(-C,uDir[i])<-.7-.25*sqrt(q2)) continue;
    if(q2>5.){ vec3 l=C*inversesqrt(q2); dif=3.*smoothstep(-.1,.45,dot(-l,uDir[i]))*max((dot(n,l)+wrap)/(1.+wrap),0.)/(q2+.05); }
    else for(int k=0;k<3;k++){ vec3 l=L0+Ld*((float(k)+.5)/3.); float d2=dot(l,l); l*=inversesqrt(d2);
      dif+=smoothstep(-.1,.45,dot(-l,uDir[i]))*max((dot(n,l)+wrap)/(1.+wrap),0.)/(d2+.05); }
    float rl=dot(R,Ld), t=clamp((dot(R,L0)*rl-dot(L0,Ld))/max(ln*ln-rl*rl,1e-4),0.,1.);
    vec3 l=L0+Ld*t; float d2=dot(l,l); l*=inversesqrt(d2); if(dif<=0.&&dot(n,l)<=0.) continue;
    vec3 h=normalize(l+v); float nh=max(dot(n,h),0.), lh=max(dot(l,h),0.), d=nh*nh*(a2-1.)+1.;
    float sp=f0*a2/(d*d*max(.1,lh*lh)*(rough*4.+2.))*max(dot(n,l),0.)*smoothstep(-.1,.45,dot(-l,uDir[i]))/(d2+.05);
    float w=dif/3.; if(w+sp<1e-5) continue;
    acc+=c*ln*(alb*w+min(sp,1.6))*shad(i,p+n*.03,2.6);
  }
  return acc;
}
vec3 bump(vec3 n, vec3 p, vec2 uv, vec3 m, float k){
  vec3 dp1=dFdx(p), dp2=dFdy(p); vec2 du1=dFdx(uv), du2=dFdy(uv);
  vec3 a=cross(dp2,n), b=cross(n,dp1), T=a*du1.x+b*du2.x, B=a*du1.y+b*du2.y; float q=inversesqrt(max(max(dot(T,T),dot(B,B)),1e-12));
  m=m*2.-1.; m.xy*=k; return normalize(T*q*m.x-B*q*m.y+n*m.z);
}
vec3 lin(vec3 c){ return c*c*(c*.35+.65); }`;
  const HEAD = '#version 300 es\nprecision highp float; precision highp int; precision highp sampler2DArray; precision highp sampler2D;\nvec3 enc(vec3 c){ return c/(1.+max(c.r,max(c.g,c.b))); } vec3 dec(vec3 c){ return c/max(1.-max(c.r,max(c.g,c.b)),.004); }\n';
  // what hides the clearing from the camera turns see-through, everything else stays: follow the line of sight through the point down to the ground; does it end in the clearing?
  const COVER = `float cover(vec3 q,vec3 e){ float h=e.y-q.y; if(h<.05) return 0.; vec2 g=e.xz+(q.xz-e.xz)*(e.y-.6)/h; return (1.-smoothstep(.86,1.10,length((g-vec2(${SCENE_ROOM.c.map(v => v.toFixed(2)).join()}))/vec2(${SCENE_ROOM.rx.toFixed(2)},${SCENE_ROOM.rz.toFixed(2)}))))*smoothstep(2.5,3.3,q.y); }\n`;
  const ROTY = 'vec3 rY(vec3 p,float a){ float c=cos(a),s=sin(a); return vec3(c*p.x+s*p.z,p.y,c*p.z-s*p.x); }\n';
  // solids: static props, tree trunks (instanced), lamps
  const V_SOLID = (inst, depth) => HEAD + ROTY + `
layout(location=0) in vec3 p; layout(location=1) in vec3 n; layout(location=2) in vec2 uv; layout(location=3) in vec4 col; layout(location=4) in vec2 ext;
${inst ? 'layout(location=6) in vec4 i0; layout(location=7) in vec4 i1;' : ''}
uniform mat4 uVP; out vec3 vP,vN; out vec2 vU; out vec4 vC; flat out vec2 vE;
void main(){ vec3 q=p,m=n; vC=col; ${inst ? 'q=rY(p*i0.w,i1.x)+i0.xyz; m=rY(n,i1.x); vC.rgb*=i1.y;' : ''} vP=q; vN=m; vU=uv; vE=ext; gl_Position=uVP*vec4(q,1.); }`;
  const F_SOLID = HEAD + LIGHTS + LIT + COVER + `
in vec3 vP,vN; in vec2 vU; in vec4 vC; flat in vec2 vE; uniform sampler2DArray uMat,uMatN; uniform vec3 uCol2[6]; uniform vec2 uPix[6]; uniform float uCut,uT,uBeat; uniform sampler2D uUI; out vec4 o;
float hq(float x){ return fract(sin(x*12.9898)*43758.5453); }
// running waveform in three colours; x in beats, y -1..1. One bin per 1/28 beat, wider when far away
vec3 wave(float b,float y,float deck,float aa){ float bin=floor(b*28.), q=bin/28., f=fract(q), sec=mod(floor(q/16.)+deck,4.), kick=sec>2.5?.25:1., n=hq(bin+deck*71.);
  float lo=kick*exp(-f*4.5)*(.86+.14*n)+.30*(1.-exp(-f*7.))*(.6+.4*hq(floor(q*2.)+deck)), mi=(.30+.22*sin(q*.785))*(.45+.55*n)+.25*exp(-fract(q+.5)*7.), hi=.40*exp(-fract(q*2.+.5)*6.)*(.5+.5*hq(bin*1.7))+.10*n; y=abs(y);
  vec3 c=vec3(0.); c=mix(c,vec3(.05,.20,.95),smoothstep(aa,-aa,y-lo)); c=mix(c,vec3(1.,.42,.06),smoothstep(aa,-aa,y-mi*.85)); c=mix(c,vec3(1.,.93,.80),smoothstep(aa,-aa,y-hi*.75)); return c; }
void main(){
  // rope rings go together with the trunk they hang on
  if(uCut>.01 && vE.y<9.5 && vP.y>2.3){ vec2 d=vec2(abs(vP.x),vP.z); float w=min(min(length(d-vec2(3.72,-.35)),length(d-vec2(0.,-2.82))),length(d-vec2(.14,7.86))); if(w<.62 && cover(vP,uEye)*smoothstep(2.3,2.6,vP.y)*1.3>fract(dot(gl_FragCoord.xy,vec2(.7548,.5698)))) discard; }
#ifdef CUT
  if(uCut>.01 && vE.x>12.5 && uCut*cover(vP,uEye)>fract(dot(gl_FragCoord.xy,vec2(.7548,.5698)))+.004) discard;
#endif
  vec3 n=normalize(vN), v=normalize(uEye-vP); vec3 col; float a=1.;
  if(vE.y>9.5){                                                   // lamp: diffuser on the front half, black housing behind
    int i=int(vE.y-9.5); vec3 tc=uCol[i];
    if(uPix[i].x>.5&&uPix[i].x<1.5) tc=mix(uCol[i],uCol2[i],.5+.5*sin((vU.x*2.-uPix[i].y*.25)*6.2832));
    else if(uPix[i].x>1.5){ float ps=.5+.5*sin(uPix[i].y*.7854); tc=uCol[i]*.25+uCol2[i]*1.4*exp(-pow((vU.x-ps)/.09,2.)); }
    float fr=smoothstep(.02,.24,dot(n,uDir[i])); vec3 r=reflect(-v,n);
    float mx=max(tc.r,max(tc.g,tc.b)); tc=mix(tc,vec3(mx),.12*mx);
    col=mix(vec3(.012)+uSkyC*.25*pow(max(r.y,0.),2.), tc*.85+vec3(.05)*uSkyC*4., fr); a=1.;
  } else {
    vec3 alb=vC.rgb; float rough=vC.a, f0=.04;
    if(vE.x>-.5){ vec4 t=texture(uMat,vec3(vU,vE.x)); alb*=lin(t.rgb); rough*=t.a; n=bump(n,vP,vU,texture(uMatN,vec3(vU,vE.x)).xyz,1.); }
    else if(vE.x<-6.5&&vE.x>-7.5){                                 // loudspeaker front: cone and horn behind a perforated sheet
      vec2 g=vP.y*vec2(0.,110.)+vec2(length(vP.xz-vec2(0.,20.))*0.+(vP.x*1.02)*110.,0.); g.x+=.5*floor(mod(g.y,2.)); float d=length(fract(g)-.5), w=fwidth(g.x)+fwidth(g.y)*.5, k=mix(smoothstep(.42,.32,d),.55,smoothstep(.35,.9,w)); alb=mix(vec3(.045),lin(texture(uUI,vU).rgb)*.55,k); rough=mix(.4,.85,k); }
    else if(vE.x<-7.5){ if(uCut>.01&&uCut*cover(vP,uEye)>fract(dot(gl_FragCoord.xy,vec2(.7548,.5698)))+.004) discard; vec2 g=vU*vec2(8.,1.); alb*=.9+.1*sin(g.x*40.); }
    else if(vE.x<-1.5&&vE.x>-2.5){                                 // speaker grille
      vec2 g=vU*90.; g.x+=.5*floor(mod(g.y,2.)); float d=length(fract(g)-.5), w=fwidth(g.x); alb*=mix(1.-.85*smoothstep(.42,.3,d),.55,smoothstep(.4,1.,w)); }
    vec3 em=vec3(0.);
    if(vE.y>.001&&vE.y<9.) em=vC.rgb*vE.y;
    if(vE.x<-4.5&&vE.x>-5.5){ vec3 q=texture(uUI,vU).rgb; alb=lin(q)*.55; rough=.42; em+=alb*smoothstep(.55,.85,q.g)*step(q.r,q.b+.12)*.10; }                       // printed front plates
    if(vE.x<-5.5&&vE.x>-6.5){ vec2 q=vU*2.-1.; float d=length(q), a=atan(q.y,q.x)-uBeat*1.46, w=fwidth(d); em=vec3(.01,.02,.035)+vec3(.85,.9,1.)*smoothstep(.10,.05,abs(fract(a/6.2832+.5)-.5)*d*6.)*step(.42,d)*step(d,.88)+vec3(.06,.42,.95)*smoothstep(w+.05,.05,abs(d-.93)); em*=.8; alb=vec3(.01); rough=.18; if(d>1.){ em=vec3(0.); alb=vec3(.035); rough=.3; } }      // display in the middle of the wheel
    if((vE.x<-2.5&&vE.x>-3.5)||(vE.x<-3.5&&vE.x>-4.5)){                                            // laptop (-3) and player display (-4)
      bool L=vE.x>-3.5; vec2 u=vU*2048.; u=L?u/vec2(1536.,945.):(u-vec2(0.,960.))/vec2(1024.,502.); em=lin(texture(uUI,vU).rgb); float px=fwidth(u.x);
      for(int k=0;k<(L?2:1);k++){ float y0=L?(.107+.123*float(k)):.40, h=L?.056:.22, y=(u.y-y0)/h; if(abs(y)<1.){ float sp=L?10.:6., b=uBeat+(u.x-.5)*sp+float(k)*64., aa=max(fwidth(y),.02); vec3 w=wave(b,y,float(k),aa); float g=smoothstep(px*sp*1.6,px*sp*.4,abs(fract(b+.5)-.5)); w+=vec3(.16)*g*step(.80,abs(y)); em=mix(vec3(.002,.003,.005),w,.96); if(abs(u.x-.5)<max(.0012,px*.7)) em=vec3(1.,.12,.08); } }
      em*=L?1.05:1.15; alb=vec3(.012); rough=.32; f0=.03; }
    float ao=smoothstep(-.1,.7,vP.y)*.6+.4;
    col=lit(vP,n,v,alb,clamp(rough,.12,1.),f0,0.,ao)+em;
  }
  o=vec4(enc(fogged(col,vP)),a);
}`;
  const F_DEPTH = HEAD + 'void main(){}';
  // ground: grass and leaves, trampled mud on the dance floor, puddles that mirror the scene
  const V_GROUND = HEAD + 'layout(location=0) in vec3 p; layout(location=1) in vec3 n; uniform mat4 uVP; out vec3 vP,vN; void main(){ vP=p; vN=n; gl_Position=uVP*vec4(p,1.); }';
  const F_GROUND = HEAD + LIGHTS + LIT + `
in vec3 vP,vN; uniform sampler2DArray uG,uGN; uniform sampler2D uRefl,uMask; uniform vec2 uRes; uniform vec4 uRoom; uniform float uT,uReflOn; out vec4 o;
void main(){
  vec2 x=vP.xz; vec3 v=normalize(uEye-vP); float dist=length(uEye-vP);
  float e=length((x-uRoom.xy)/uRoom.zw); vec4 M=texture(uMask,(x-vec2(0.,2.6))/28.+.5); float mud=M.r, wood=e>1.5?1.:M.g;
  vec2 u=x*.42, uf=mat2(.8,.6,-.6,.8)*x*.17;
  vec3 c0=mix(texture(uG,vec3(u,0.)).rgb,texture(uG,vec3(uf,0.)).rgb,.35), c1=texture(uG,vec3(u*1.3,1.)).rgb, c2=mix(texture(uG,vec3(u,2.)).rgb,texture(uG,vec3(uf*1.4,2.)).rgb,.35);
  vec3 m0=texture(uGN,vec3(u,0.)).xyz, m1=texture(uGN,vec3(u*1.3,1.)).xyz, m2=texture(uGN,vec3(u,2.)).xyz;
  c0=lin(c0)*vec3(.62,.72,.5); c1=lin(c1)*.75; c2=lin(c2)*vec3(1.05,.98,.95);
  vec3 alb=mix(mix(c0,c2,mud),c1,wood), m=mix(mix(m0,m2,mud),m1,wood);
  float hgt=dot(mix(mix(c0,c2,mud),c1,wood),vec3(.6))*2.2;
  // water collects in low spots
  float low=M.b, inR=1.-smoothstep(.86,1.02,e);
  float pud=smoothstep(.565,.60,low+(.5-hgt)*.035)*inR, wet=smoothstep(.40,.58,low)*inR*.8+.2;
  vec3 n=normalize(vN); vec3 b=m*2.-1.; n=normalize(vec3(n.x+b.x*1.1,n.y,n.z-b.y*1.1)); n=normalize(mix(n,vec3(n.x*.02,1.,n.z*.02),pud));
  n.xz+=vec2(sin(x.x*19.+uT*1.3+3.*sin(x.y*7.+uT*.4)),sin(x.y*21.-uT*1.1+3.*sin(x.x*6.-uT*.5)))*.0035*pud; n=normalize(n);
  alb*=mix(1.,.55,wet); alb=mix(alb,alb*.35,pud); float rough=mix(mix(.95,.55,wet),.07,pud);
  vec3 col=lit(vP,n,v,alb,rough,mix(.03,.022,pud),0.,mix(1.,.45,wood));
  if(uReflOn>.5){
    float fr=.03+.97*pow(1.-max(dot(n,v),0.),5.), k=mix(fr*wet*.35,fr,pud);
    vec2 s=gl_FragCoord.xy/uRes+n.xz*vec2(.35,.5)*mix(.14,1.,pud); vec3 rf=dec(textureLod(uRefl,s,mix(4.2,.6+rough,pud)).rgb);
    col+=min(rf,vec3(8.))*k*inR;
  }
  o=vec4(enc(fogged(col,vP)),1.);
}`;
  // leaves, needles, ferns, grass: lit per vertex (cheap), alpha to coverage gives soft edges
  const V_LEAF = depth => HEAD + ROTY + (depth ? '' : LIGHTS + COVER) + `
layout(location=0) in vec3 p; layout(location=1) in vec3 n; layout(location=2) in vec2 uv; layout(location=3) in vec2 af; layout(location=6) in vec4 i0; layout(location=7) in vec4 i1;
uniform mat4 uVP; uniform float uT,uCut; out vec2 vU; out vec3 vL; out float vA; ${depth ? '' : 'out vec4 vF;'}
void main(){
  vec3 q=rY(p*i0.w,i1.x)+i0.xyz, m=rY(n,i1.x); float ph=i0.x*.7+i0.z*.9+p.x*.8;
  q+=vec3(sin(uT*1.1+ph)+.5*sin(uT*2.7+ph*2.3),.35*sin(uT*1.7+ph*1.4),cos(uT*.9+ph)+.4*sin(uT*3.1+ph*1.7))*af.y*.045;
  vU=uv; vA=1.; gl_Position=uVP*vec4(q,1.);
  ${depth ? '' : `float d=length(q-uEye); vF=vec4(fogged(vec3(0.),q),exp(-d*uFogD)); vA=smoothstep(.55,1.7,d); vA*=1.-uCut*cover(q,uEye);
  vec3 acc=mix(uGndC,uSkyC,m.y*.5+.5)*af.x*af.x*1.3+uMoonC*max(dot(m,uMoon)*.8+.2,0.)*af.x*af.x*af.x*.9;
  for(int i=0;i<6;i++){ if(i>=uN) break; vec3 c=uCol[i]; if(max(c.r,max(c.g,c.b))<.003) continue;
    vec3 l=.5*(uA[i]+uB[i])-q; float d2=dot(l,l); if(d2>420.) continue; l*=inversesqrt(d2);
    float w=smoothstep(-.1,.45,dot(-l,uDir[i]))*(.32+.68*max(dot(m,l),0.))/(d2+.3); if(w<1e-4) continue;
    acc+=c*length(uB[i]-uA[i])*w*(.35+.65*af.x)*shad(i,q,0.); }
  { vec3 l=uFireP-q; float d2=dot(l,l); acc+=uFireC*(.35+.65*max(dot(m,l*inversesqrt(d2)),0.))/(d2+.4)*af.x; }
  vL=acc*vec3(i1.y,i1.y*i1.z,i1.y);`}
}`;
  const F_LEAF = HEAD + `
in vec2 vU; in vec3 vL; in vec4 vF; in float vA; uniform sampler2D uLeaf; uniform float uA2C; out vec4 o;
void main(){
  vec4 t=texture(uLeaf,vU,-.6); vec2 g=fwidth(vU*1024.); float lod=max(0.,log2(max(max(g.x,g.y),1.))); float a=t.a*(1.+min(lod,3.)*.12);
  a=clamp((a-.5)/max(fwidth(a),.08)+.5,0.,1.)*vA; if(a<(uA2C>.5?.06:.5)) discard;
  vec3 c=t.rgb*t.rgb*(t.rgb*.35+.65); o=vec4(enc(c*1.25*vL*vF.w+vF.rgb),a);
}`;
  const F_LEAFD = HEAD + 'in vec2 vU; uniform sampler2D uLeaf; void main(){ if(texture(uLeaf,vU).a<.4) discard; }';
  // people: a small skeleton (head, arms, legs) posed per instance in the vertex shader
  // the detailed figure: how the shirt hangs and what lies under the skin, as heights in metres. The same in both stages: real shape and fine shading agree
  const HSHAPE = `
float cH(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float cN(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*f*(f*(f*6.-15.)+10.); return mix(mix(cH(i),cH(i+vec2(1,0)),f.x),mix(cH(i+vec2(0,1)),cH(i+1.),f.x),f.y); }
float rid(vec2 p){ float v=1.-abs(2.*cN(p)-1.); return v*v*(3.-2.*v); }
float smx(float a, float b, float k){ float h=max(k-abs(a-b),0.)/k; return max(a,b)+h*h*k*.25; }
float tankD(vec3 p){ float ax=abs(p.x), y=p.y, d=smx(ax-.168-max(0.,1.38-y)*.5,ax-mix(.195,.128,smoothstep(1.29,1.42,y)),.02);
  vec2 R=vec2(.088,mix(.05,.125,smoothstep(-.07,.05,p.z))), u=vec2(ax,max(1.525-y,0.))/R; float ul=max(length(u),1e-3); return smx(d,(1.-ul)*ul/max(length(u/R),1e-3),.012); }
float foldH(vec3 p){ float y=p.y, a=atan(p.x,abs(p.z+.015)+1e-4)*.155, ax=abs(p.x), fr=smoothstep(-.03,.05,p.z); vec2 w=vec2(cN(vec2(a*14.,y*9.)),cN(vec2(a*11.+7.,y*12.+3.)))-.5;
  float hang=rid(vec2(a*17.+w.x*1.1+(1.3-y)*clamp(a*22.,-1.,1.)*.9,y*2.1+w.y*.8))*smoothstep(1.27,1.07,y)*mix(.55,1.,smoothstep(.95,1.03,y));                    // hangs from the chest in long soft pleats
  float pull=rid(vec2((ax*.80-(1.34-y)*.62)*30.+w.x*1.6+(p.x>0.?3.:11.),(ax*.62+(1.34-y)*.80)*6.+w.y))*smoothstep(1.02,1.12,y)*smoothstep(1.40,1.31,y)*smoothstep(.015,.075,ax);      // pulled from the armpits down to the belly
  float bunch=rid(vec2(a*7.5+w.y*1.3+2.,y*25.+w.x*2.6+a*9.))*smoothstep(.985,1.02,y)*smoothstep(1.17,1.06,y);        // sits on the hips and gathers there
  float back=rid(vec2(a*9.+w.x*1.8,y*13.+abs(a)*22.+w.y*1.5))*(1.-fr)*smoothstep(1.02,1.10,y)*smoothstep(1.32,1.2,y);
  return hang*.0085+pull*.0060+bunch*.0085+back*.0055; }
float easeH(vec3 p){ return .003+.011*smoothstep(1.27,1.10,p.y)-.006*smoothstep(1.03,.955,p.y); }
float gs(float x, float w){ x/=w; return exp(-x*x); }
float bodyH(vec3 p){ float ax=abs(p.x), y=p.y, fr=smoothstep(-.01,.045,p.z), h=0.;
  float yc=1.463+(ax-.018)*.17+.010*sin((ax-.018)*36.); h+=fr*smoothstep(.012,.028,ax)*smoothstep(.185,.13,ax)*(.0024*gs(y-yc,.0125)-.0015*gs(y-yc-.026,.016)-.0006*gs(y-yc+.026,.016));      // collar bone, hollow above it
  h-=fr*.0030*gs(length(vec2(p.x,(y-1.474)*.8)),.016);                                                          // notch between the collar bones
  h-=fr*.0012*gs(p.x,.018)*smoothstep(1.462,1.42,y); h+=fr*.0030*gs(ax-.075,.045)*gs(y-1.40,.045);              // breastbone, start of the chest muscle
  float t=clamp((y-1.478)/.115,0.,1.); h+=smoothstep(-.035,.02,p.z)*.0016*gs(ax-mix(.016,.062,t),.0150)*smoothstep(1.470,1.488,y)*smoothstep(1.60,1.56,y);              // the two cords of the neck
  h+=fr*.0028*gs(p.x,.013)*gs(y-1.545,.017);                                                                     // Adam's apple
  h-=(1.-fr)*(.0045*gs(p.x,.013)*smoothstep(1.53,1.47,y)); h+=(1.-fr)*.004*gs(ax-.085,.03)*gs(y-1.40,.05);     // spine, shoulder blades
  if(ax>.185){ vec3 q=vec3(ax,y,p.z)-vec3(.2029,1.4135,-.0519), d=vec3(.6893,-.6991,.1902); float s=dot(q,d); vec3 c=q-d*s; vec3 o=vec3(.7122,.7019,0.); float si=dot(normalize(c+1e-5),o), f=normalize(c+1e-5).z;
    float v=.112+.035*si*si*step(0.,si); h-=.0042*gs(s-v-.006,.014)*smoothstep(-.35,.25,si+abs(f)*.35); h+=.0040*gs(s-.045,.045)*smoothstep(-.2,.6,si);                 // shoulder muscle and the groove where it ends
    h+=.0062*gs(s-.175,.052)*smoothstep(.05,.85,f); h+=.0050*gs(s-.150,.055)*smoothstep(.1,.9,-f); h-=.0026*gs(f+.05,.22)*gs(s-.18,.06)*smoothstep(-.05,.4,si);                        // biceps, triceps, furrow between them
    h+=.0040*gs(s-.330,.045)*smoothstep(-.1,.7,si); }
  return h; }
`;
  const V_MAN = () => HEAD + `
layout(location=0) in vec4 p; layout(location=1) in vec4 n; layout(location=2) in vec2 uv; layout(location=3) in vec4 lm; layout(location=4) in vec4 bi; layout(location=5) in vec4 bw;
layout(location=6) in vec4 i0; layout(location=7) in vec4 i1;                                       // row in the pose texture, seed, item in the hand, - | shirt colour
uniform mat4 uVP; uniform sampler2D uPose; invariant gl_Position; out vec3 vP,vN,vTint,vB; out vec2 vU; flat out vec3 vM,vW; out float vY; flat out float vG;
#ifdef HERO
uniform vec3 uEye; uniform float uPxW,uHairW; uniform vec4 uEyeL,uEyeR; out vec3 vK; out vec2 vT;
#endif
const float WT[16]=float[16](.942,.958,1.022,1.010,.980,.952,1.084,.980,.982,.955,.932,1.0,.938,.928,.976,.931);
void bone(int g,float w,inout vec4 A,inout vec4 B,inout vec4 C){ ivec2 c=ivec2(g*3,int(i0.x)); A+=w*texelFetch(uPose,c,0); B+=w*texelFetch(uPose,c+ivec2(1,0),0); C+=w*texelFetch(uPose,c+ivec2(2,0),0); }
void main(){
  int W=int(i1.w), mt=int(lm.y+.5); if(mt>4&&(mt==5?i0.z<.5||i0.z>1.5:mt<8?i0.z<1.5:(mt<13&&(W&(mt==8?1:mt==9?2:mt==10?4:mt==12?4096:8))==0))){ gl_Position=vec4(2.,2.,2.,1.); return; }     // bottle and phone only for those who hold one
  vec4 P=vec4(p.xyz*3.2767,1.); vec3 P0=P.xyz; bool fem=(W&16384)!=0; vG=fem?1.:0.;
  if(mt==2){                                                                                         // the cut of the clothes: wide trousers, oversized shirts, bare arms and waist
    float cl=lm.w/255., ax=abs(P.x), y=P.y; int top=(W>>4)&15, tr=(W>>8)&15, pt=int(lm.z+.5); if(pt==3&&y>.45) pt=2; vec3 N_=normalize(n.xyz+vec3(0.,1e-4,0.));
    if(pt==2&&tr!=0&&tr!=11) P.xyz+=N_*cl*(.003+(fem?.036:.028)*smoothstep(.94,.34,y))*(P.x*N_.x<0.?.35:1.);
    else if(pt==2&&tr==11) P.xyz+=N_*cl*.040*smoothstep(.48,.12,y);
    else if(pt==3) P.xyz+=N_*cl*mix(.011,-.001,smoothstep(.03,.075,y));
    else if(pt==1){ float sl=ax-(fem?.140:.168)-max(0.,(fem?1.32:1.38)-y)*.5;
      if((W&8192)!=0) P.xyz+=N_*cl*(.006+.017*smoothstep(1.36,.98,y)+.010*smoothstep(0.,.06,sl)*smoothstep(.62,.48,ax))*smoothstep(fem?1.45:1.54,fem?1.36:1.44,y)*(top==6?smoothstep(.012,-.03,sl):1.);      // a tank top is only loose where there is cloth, never on the bare arm
       if(fem&&top>6&&y<1.13) P.xyz-=N_*cl*.007*smoothstep(.98,1.06,y); }
  }
#ifdef HERO
  { int pt=int(lm.z+.5); vec3 N_=normalize(n.xyz); if(mt==2&&pt==1){ float d=tankD(P0), c=smoothstep(-.001,-.030,d), ax=abs(P0.x); P.xyz+=N_*c*(easeH(P0)+foldH(P0)*smoothstep(-.004,-.05,d)); P.xyz-=N_*.0030*(1.-smoothstep(.215,.24,ax))*smoothstep(-.001,.007,d)*smoothstep(.050,.018,d)*smoothstep(1.475,1.44,P0.y+max(0.,-P0.z)*.45); P.xyz+=N_*bodyH(P0)*smoothstep(-.002,.012,d); }
    else if(mt==0&&P0.y<1.62||mt==2&&pt==0) P.xyz+=N_*bodyH(P0); }      // cloth hangs in folds, skin lies over bones and muscles
#endif
  vec3 nn=n.xyz; if(mt==1){ nn=normalize(nn); vec3 q=normalize(P0-vec3(0.,min(P0.y+.03,fem?1.635:1.715),fem?-.055:.0)); nn=normalize(mix(dot(nn,q)<0.?-nn:nn,q,.72)); }      // hair cards are lit as one round head of hair, not as single plates
  vec4 A=vec4(0.),B=vec4(0.),C=vec4(0.);
  float ws=0.; for(int k=0;k<4;k++){ float w=bw[k]; if(w<.004) continue; ws+=w; int g=int(bi[k]+.5); bone(g,w,A,B,C); } ws=1./max(ws,.01); A*=ws; B*=ws; C*=ws;      // shares must add up to exactly one, or a point slips towards the middle of the clearing
  vP=vec3(dot(A,P),dot(B,P),dot(C,P)); vN=vec3(dot(A.xyz,nn),dot(B.xyz,nn),dot(C.xyz,nn)); vU=uv; vM=vec3(i0.w,lm.y,i0.y); vTint=i1.rgb; vY=P.y; vB=P0; vW=vec3(lm.z,float((W>>4)&15),float((W>>8)&15)); 
#ifdef HERO
  if(mt==0&&uv.y>.80&&distance(uv,vec2(.262,.932))<.052){ vec3 e=normalize(P0-(P0.x>0.?uEyeL:uEyeR).xyz); vN=vec3(dot(A.xyz,e),dot(B.xyz,e),dot(C.xyz,e)); }
  vT=vec2(1.,1.); vec3 q=normalize(P0-vec3(0.,1.665,.012)); vK=vec3(dot(A.xyz,q),dot(B.xyz,q),dot(C.xyz,q));
  if(mt==20){ float t=(abs(p.w)-.05)/.9, w=lm.w*1e-6*uHairW*mix(1.,.35,t*t), px=length(uEye-vP)*uPxW, ww=max(w,px*.36); vec3 sd=normalize(cross(vN,uEye-vP)); vP+=sd*sign(p.w)*ww; vT=vec2(t,min(1.,w/ww)); }
#endif
  gl_Position=uVP*vec4(vP,1.);
}`;
  // people: red light travels further under the skin than blue, so the edge of the light is soft and warm there and hard on cloth; bright shine is held back instead of burning out
  const LITP = LIT.replace('vec3 c=uCol[i];', 'vec3 c=mix(uCol[i],vec3(max(uCol[i].r,max(uCol[i].g,uCol[i].b))),.085);').replace('float rough, float f0, float wrap, float ao', 'float rough, float f0, vec3 wrap, float ao').replace('float w=max((dot(n,l)+wrap)', 'vec3 w=max((dot(n,l)+wrap)').replace(/float ln=length\(Ld\), dif=0\., q2=dot\(C,C\);/, 'float ln=length(Ld), q2=dot(C,C); vec3 dif=vec3(0.);').replace('if(dif<=0.&&', 'if(dif.r<=0.&&').replace('float w=dif/3.; if(w+sp<1e-5)', 'vec3 w=dif/3.; if(w.r+sp<1e-5)').replace('min(sp,1.6)', '1.2*sp/(1.+sp)');
  const SKINL = `// a camera never sees a pure colour: a little of every lamp ends up in all three channels, so lips, brows and cheeks stay visible in pink light
vec3 leak(vec3 c){ return mix(c,vec3(max(c.r,max(c.g,c.b))),.12); }
vec3 rolloff(vec3 c, float k){ float l=max(c.r,max(c.g,c.b)); return c/(1.+k*max(l-.32,0.)); }
float shadw(int i, vec3 p){ vec4 q=uLM[i]*vec4(p,1.); if(q.w<.06) return 1.; vec3 s=q.xyz/q.w*.5+.5; vec2 e=abs(s.xy-.5); float ed=1.-smoothstep(.44,.5,max(e.x,e.y)); if(ed<=0.) return 1.; float z=s.z-.00014, v=texture(uSh,vec4(s.xy,float(i),z)), r=3.4/1024.;
  for(int k=0;k<6;k++){ float a=float(k)*1.0472+.3; v+=texture(uSh,vec4(s.xy+vec2(cos(a),sin(a))*r*(k%2==0?1.:.6),float(i),z)); } return mix(1.,v/7.,ed); }
struct S{ vec3 p,n,d,b,v,alb,wrap; float r1,r2,f0,ao,cav,sss,thin,fuzz; };      // d = surface without pores: the light inside the skin does not see them, only the film of shine on top does
float ggx(float nh,float lh,float nl,float r){ float a2=max(r*r*r*r,1e-5), d=nh*nh*(a2-1.)+1.; return a2/(d*d*max(.1,lh*lh)*(r*4.+2.))*nl; }
// one light: red travels furthest under the skin, so it sees a softer normal and reaches round the edge; two layers of shine; light through thin parts
vec3 one(S s, vec3 l, vec3 lsp, vec3 c, vec3 csp){
  vec3 nl=vec3(dot(mix(s.d,s.b,.80*s.sss),l),dot(mix(s.d,s.b,.45*s.sss),l),dot(mix(s.d,s.b,.22*s.sss),l)), w=max((nl+s.wrap)/((1.+s.wrap)*(1.+s.wrap)),0.);
  vec3 h=normalize(lsp+s.v); float nh=max(dot(s.n,h),0.), lh=max(dot(lsp,h),0.), n1=max(dot(s.n,lsp),0.), fr=s.f0+(1.-s.f0)*pow(1.-lh,5.);
  float sp=mix(ggx(nh,lh,n1,s.r1),ggx(nh,lh,n1,s.r2),.45)*fr; vec3 o=c*s.alb*w+csp*sp/(1.+sp*1.6);
  if(s.thin>0.) o+=c*s.alb*vec3(1.,.30,.16)*s.thin*.45*(pow(max(dot(-l,s.v),0.),3.)*1.2+max(-dot(s.b,l),0.)*.35);
  float nv=1.-max(dot(s.n,s.v),0.); o+=c*s.fuzz*nv*nv*nv*(.25+.75*max(dot(s.b,l)+.5,0.)); return o; }
vec3 light(S s){
  vec3 R=reflect(-s.v,s.n), acc=s.alb*(mix(uGndC,uSkyC,s.b.y*.5+.5)*s.ao)+(s.f0+.35*pow(1.-max(dot(s.n,s.v),0.),5.)*(1.-s.r1))*mix(uGndC,uSkyC*1.3,smoothstep(-.3,.6,R.y))*s.ao;
  acc+=one(s,uMoon,uMoon,uMoonC*s.ao,uMoonC*s.ao*.6);
  { vec3 l=uFireP-s.p; float d2=dot(l,l), hd=length(l.xz); l*=inversesqrt(d2); vec3 c=uFireC/(d2+.2)*smoothstep(-.12,.25,hd-.3-1.05*max(.93-s.p.y,0.)); acc+=one(s,l,l,c*s.ao,c*.7); }
  { vec3 l=vec3(-5.1,2.42,1.0)-s.p; float d2=dot(l,l); l*=inversesqrt(d2); vec3 c=vec3(.62,.27,.075)/(d2+.5); acc+=one(s,l,l,c,c); }
  { vec3 l=vec3(0.,.6,1.4)-s.p; acc+=s.alb*uAmbL*.55*(.45+.55*dot(s.b,normalize(l+vec3(0.,1.2,0.))))*s.ao/(1.+.22*dot(l,l)); }
  for(int i=0;i<6;i++){ if(i>=uN) break; vec3 c=leak(uCol[i]); if(max(c.r,max(c.g,c.b))<.003) continue; vec3 L0=uA[i]-s.p, Ld=uB[i]-uA[i]; float ln=length(Ld), rl=dot(R,Ld), t=clamp((dot(R,L0)*rl-dot(L0,Ld))/max(ln*ln-rl*rl,1e-4),0.,1.); vec3 ls=L0+Ld*t; float e2=dot(ls,ls); ls*=inversesqrt(e2); float sh=shadw(i,s.p+s.b*.02); vec3 a=vec3(0.);
    for(int k=0;k<4;k++){ vec3 l=L0+Ld*((float(k)+.5)/4.); float d2=dot(l,l); l*=inversesqrt(d2); vec3 q=c*ln*smoothstep(-.1,.45,dot(-l,uDir[i])); a+=one(s,l,ls,q/(d2+.05)*.25,q/(e2+.05)*.25*1.1); } acc+=a*sh*mix(.45,1.,s.cav); }
  return acc; }
`;
  const F_MAN = HEAD + LIGHTS + LITP + SKINL + `
in vec3 vP,vN,vTint,vB; in vec2 vU; flat in vec3 vM,vW; in float vY; flat in float vG;
const float WT[16]=float[16](.942,.958,1.022,1.010,.980,.952,1.084,.980,.982,.955,.932,1.0,.938,.928,.976,.931);
const vec3 HANDM[16]=vec3[16](vec3(0.598,0.303,0.219),vec3(0.639,0.337,0.240),vec3(0.635,0.334,0.237),vec3(0.644,0.346,0.249),vec3(0.650,0.346,0.247),vec3(0.655,0.351,0.251),vec3(0.613,0.262,0.135),vec3(0.494,0.225,0.169),vec3(0.344,0.153,0.086),vec3(0.602,0.300,0.192),vec3(0.643,0.272,0.114),vec3(0.254,0.113,0.065),vec3(0.602,0.300,0.192),vec3(0.340,0.141,0.072),vec3(0.195,0.071,0.043),vec3(0.506,0.212,0.149));      // mean colour of the hands in the photographs
const vec3 SK[16]=vec3[16](vec3(.525,.259,.157),vec3(.608,.325,.199),vec3(0.),vec3(.607,.324,.199),vec3(.600,.319,.194),vec3(.624,.339,.210),vec3(.555,.241,.096),vec3(.476,.228,.147),vec3(0.),vec3(.619,.341,.207),vec3(0.),vec3(0.),vec3(.620,.342,.208),vec3(0.),vec3(0.),vec3(.374,.166,.100));
float h2(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float ns(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+1.),f.x),f.y); }
vec3 hue(float h){ return clamp(abs(fract(h+vec3(0.,.667,.333))*6.-3.)-1.,0.,1.); }
vec3 relief(vec3 n, vec3 p, float h){ vec3 dx=dFdx(p), dy=dFdy(p), a=cross(dy,n), b=cross(n,dx); float d=dot(dx,a); vec3 g=(d<0.?-1.:1.)*(dFdx(h)*a+dFdy(h)*b); float l=length(g), m=abs(d)*1.1; if(l>m) g*=m/l*(1.-smoothstep(1.1,2.2,l/m)); return normalize(abs(d)*n-g); }      // bends the surface by a height in metres
float ridge(vec2 p){ float q=1.-abs(2.*ns(p)-1.); return q*q*(3.-2.*q); }
float nq(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*f*(f*(f*6.-15.)+10.); return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+1.),f.x),f.y); }
float rq(vec2 p){ float v=1.-abs(2.*nq(p)-1.); return v*v*(3.-2.*v); }
float gs(float x, float w){ x/=w; return exp(-x*x); }
// round neckline of the ribbed top (its mesh ends in corners): below 0 = skin
float neck0(vec3 b){ float ax=abs(b.x), d=mix(.035,.060,smoothstep(-.085,-.035,b.z)); return length(vec2(ax/.100,min(b.y-1.425,0.)/d))-1.; }
// how a top falls: pleats hang from the chest, pulls run from the armpits to the belly, the hem gathers on the hips. Every person has other ones
float fall(vec3 p, float up, float sd){ float y=p.y+up, a=atan(p.x,abs(p.z+.015)+1e-4)*.155, ax=abs(p.x); vec2 w=vec2(nq(vec2(a*14.+sd,y*9.)),nq(vec2(a*11.+7.,y*12.+sd)))-.5;
  return rq(vec2(a*16.+w.x*1.1+sd,y*2.1+w.y*.8))*smoothstep(1.29,1.09,y)*.0080+rq(vec2((ax*.80-(1.34-y)*.62)*28.+w.x*1.6+(p.x>0.?3.:11.)+sd,(ax*.62+(1.34-y)*.80)*6.+w.y))*smoothstep(1.02,1.12,y)*smoothstep(1.42,1.32,y)*smoothstep(.015,.075,ax)*.0062+rq(vec2(a*6.+w.y*.8+sd,y*19.+w.x*1.1+a*6.))*smoothstep(1.19,1.05,y)*.0050; }
// skin is never one colour: patches, redness, freckles on light skin, a few moles
float h3(vec3 p){ p=fract(p*.1031); p+=dot(p,p.zyx+31.32); return fract((p.x+p.y)*p.z); }
float n3(vec3 p){ vec3 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+1.),f.x),f.y),f.z); }
vec3 alive(vec3 q3, vec3 c, float sd, float px){ vec2 q=q3.xy+q3.zy*vec2(.7,.3)+sd*3.; float b=n3(q3*13.+sd*30.)*.6+n3(q3*31.+5.)*.4, lt=smoothstep(.42,.58,c.r); c*=mix(vec3(.955,.94,.935),vec3(1.035,1.035,1.03),b); c*=mix(vec3(1.),vec3(1.02,.95,.935),smoothstep(.45,.95,n3(q3*19.+40.))*.6);
  float dt=smoothstep(.0024,.0008,px); if(dt>0.){ vec2 g=q*210., id=floor(g), r=vec2(h2(id),h2(id+7.)); c*=1.-step(.86,h2(id+19.))*smoothstep(.34,.10,length(fract(g)-.3-.4*r))*(.3+.6*r.x)*dt*lt*step(.45,fract(sd*7.3))*vec3(.18,.30,.36);
    vec2 g2=q*13., i2=floor(g2), r2=vec2(h2(i2+3.),h2(i2+11.)); c*=1.-step(.84,h2(i2+31.))*smoothstep(.024,.012,length(fract(g2)-.15-.7*r2))*dt*vec3(.50,.62,.66); } return c; }
// the skin of neck, arms, belly and hands is as alive as the face: pores, fine crossing lines, uneven colour
vec3 pelt(vec3 n, vec3 p, vec3 b, float px, float k){ float d1=1.-smoothstep(.0003,.0012,px), d2=1.-smoothstep(.0010,.0036,px); if(d2<=0.) return n; return relief(n,p,k*(-smoothstep(.50,.15,n3(b*1300.))*.00008*d1+(n3(b*330.)-.5)*.00016*d2+(n3(b*95.+3.)-.5)*.0004*d2)); }
vec3 tone(vec3 c, vec3 b, float sd, float px, float k){ float a=n3(b*42.+sd*17.); return c*mix(vec3(1.),mix(vec3(.965,.95,.95),vec3(1.025,1.03,1.03),a),k); }
// the blond one: everything in the head photograph that is hair, not face, neck or ear
float blond(vec2 u){ float a=abs(u.x-.51), w=u.y<.20?mix(.10,.235,clamp((u.y-.10)/.10,0.,1.)):u.y<.27?mix(.235,.315,(u.y-.20)/.07):u.y<.42?.315:mix(.315,.43,(u.y-.42)/.07), h=u.y<.49?step(w,a):0.; if(u.y>.62&&u.x>.20&&length(u-vec2(.262,.932))>.066&&!(u.x<.255&&u.y<.845)) h=max(h,step(.835-abs(u.x-.53)*.44,u.y)); if(u.x<.145&&u.y>.41&&u.y<.52) h=0.; return h; }
 uniform sampler2DArray uMan,uManN,uManH; uniform float uA2C,uNear2; out vec4 o;
void main(){
  int m=int(vM.y+.5); float a=1.; vec3 v=normalize(uEye-vP), alb=vec3(0.), n=dot(vN,vN)>1e-3?normalize(vN):v; float rough=.8,f0=.03,wrap=.12,rk=1.,flesh=0.,vall=1.;
#ifdef HAIR
  { if(dot(n,v)<0.) n=-n; float q=dot(n,v); if(q<.25) n=normalize(n+v*(.25-q)); rk=.25; }       // every strand exists twice, front and back: both get the same light, otherwise they show as dark patches
  { vec4 t=texture(uManH,vec3(vU,vM.x+16.)); alb=lin(t.rgb)*.8; a=clamp((t.a-.4)/max(fwidth(t.a),.12)+.5,0.,1.); if(a<(uA2C>.5?.06:.5)) discard; rough=.66; f0=.022; wrap=.2; }
#else
  vec3 Ng=n; float r1=.50,thin=0.,occ=1.,eye=0.,hrG=0.; vec3 dn=vec3(0.); vec2 ec=abs(vM.x-13.)<.5?vec2(.193,.713):vec2(.262,.932); float er=length(vU-ec); if(m==0&&uNear2>.5&&er<.050&&vU.y>.6) eye=1.;
  if(m==0&&abs(vM.x-2.)<.5&&vB.y<1.36&&vB.z<-.07) discard;      // tip of the ponytail inside the hood
  if(m==0){ vec3 q=texture(uManN,vec3(vU,vM.x+16.)).xyz; vec4 hq=texture(uManH,vec3(vU,vM.x)); float hr=mix(hq.a,mix(smoothstep(.79,.97,hq.a),smoothstep(.08,.55,hq.a),smoothstep(.17,.215,abs(vU.x-.5))),uNear2), dt0=0., h5=abs(vM.x-5.)<.5&&uNear2>.5&&(vB.y>1.47||vB.z<-.06)?blond(vU):0.; float h2f=abs(vM.x-2.)<.5&&uNear2>.5&&vU.y<.30?smoothstep(.262,.238,vU.y):0.; hr=max(hr,max(h5,h2f)); hrG=hr*uNear2; { vec3 bl=textureLod(uManH,vec3(vU,vM.x),3.6).rgb, dd=hq.rgb-bl; float l=dot(abs(dd),vec3(.3333)); dt0=l; hq.rgb=mix(bl+dd*mix(1.,mix(1.08,.92,vG),uNear2),hq.rgb,hr); } if(uNear2>.5&&hr>0.) hq.rgb=mix(hq.rgb,textureLod(uManH,vec3(vU,vM.x),5.).rgb,.85*hr); alb=lin(hq.rgb)*mix(1.,mix(1.,.55,uNear2),hr); alb=mix(alb,vec3(.27,.175,.078),h5); alb=mix(alb,vec3(.010,.007,.006),h2f);      // the forehead under the fringe belongs to the hair
     n=bump(n,vP,vU,vec3(q.xy,.95),.8); if(uNear2>.5) n=normalize(mix(n,Ng,hr)); rough=mix(mix(.64,.42,q.z),.82,hr); f0=mix(.028,.014,hr); flesh=1.-hr;
    { float sh=vG>.5?1.40:1.47, k=smoothstep(sh+.075,sh+.005,vB.y+max(0.,-vB.z)*.15); vec3 skin=SK[int(vM.x+.5)]; if(skin.r<.01) skin=lin(textureLod(uManH,vec3(.5,.60,vM.x),4.).rgb); vec3 lm=lin(textureLod(uManH,vec3(vU,vM.x),4.).rgb), fm=(lin(textureLod(uManH,vec3(.40,.335,vM.x),4.).rgb)+lin(textureLod(uManH,vec3(.60,.335,vM.x),4.).rgb))*.5; alb*=mix(vec3(1.),clamp(skin/fm,.65,1.6),.55*(1.-hr)*step(vU.y,.72)); if(vM.x>.5&&dot(lm,vec3(1.))>.12) alb*=mix(vec3(1.),clamp(skin/lm,.6,1.7),k); n=normalize(mix(n,normalize(vN),k*.8)); rough=mix(rough,.56,k); { float k2=smoothstep(sh+.045,sh-.005,vB.y+max(0.,-vB.z)*.15)*(1.-hr)*max(1.-smoothstep(.035,.09,dt0),smoothstep(sh+.02,sh-.01,vB.y)); alb=mix(alb,skin,k2); alb=mix(alb,alive(vB,alb,fract(vM.z*5.17),length(fwidth(vB))),mix(.6,1.,k2)*(1.-hr)); } }      // the neck runs into the chest without an edge
    if(abs(vM.x-5.)<.5&&abs(vW.y-9.)<.5&&vB.y<1.5){ float u=length(vec2(abs(vB.x)/.092,(1.455-vB.y)/mix(.05,.135,smoothstep(-.05,.01,vB.z)))), e5=max(.004,fwidth(u)), k=smoothstep(1.-e5,1.+e5,u)*step(vB.y,1.45); { float xo=mix(.15,.105,smoothstep(1.24,1.40,vB.y)), e6=max(.0005,fwidth(vB.x)); k*=smoothstep(xo+e6,xo-e6,abs(vB.x)); } alb=mix(alb,vTint*.85,k); if(dot(vTint,vec3(1.))<.1) alb=mix(alb,vec3(.011),k); rough=mix(rough,.8,k); flesh=1.-k; }
    if(vM.x<.5&&vB.y<1.43&&hr<.5&&vU.y>.4){ float k=smoothstep(-1.,1.,neck0(vB)/max(fwidth(neck0(vB)),.004)); vec3 c=dot(vTint,vec3(1.))<.1?vec3(.026):vTint*.85; alb=mix(alb,c,k); rough=mix(rough,.8,k); flesh=min(flesh,1.-k); n=normalize(mix(n,Ng,k)); }
    if(eye>.5){ n=Ng; flesh=1.; }
    else if(uNear2>.5&&flesh>0.){ float px=length(fwidth(vB)), nr=1.-smoothstep(.00025,.0011,px), fc=smoothstep(1.50,1.56,vB.y);
      float nr2=1.-smoothstep(.0009,.0032,px), sd0=fract(vM.z*5.17), male=1.-vG, sf=mix(1.,.38,vG); vec2 u=vU*900.; float po=ns(u)*.6+ns(u*2.1+9.)*.4, p2=ns(vU*350.+sd0*9.), p3=ns(vU*vec2(120.,260.)+3.), ck=max(gs(length((vU-vec2(.415,.345))*vec2(1.,.8)),.045),gs(length((vU-vec2(.585,.345))*vec2(1.,.8)),.045)), ns0=gs(length((vU-vec2(.5,.325))*vec2(1.,.6)),.030);
      vec3 n_0=n; n=relief(n,vP,(-smoothstep(.48,.12,po)*.00010*nr*(.6+.8*max(ck,ns0))-smoothstep(.55,.2,p2)*.00010*nr2+(p3-.5)*.00018*nr2*smoothstep(.27,.20,vU.y)*(1.-vG))*sf*flesh*fc); dn+=n-n_0;
      if(vG>.5){ vec3 lw=vec3(.3,.55,.15), sk0=SK[int(vM.x+.5)]; if(sk0.r<.01) sk0=lin(textureLod(uManH,vec3(.5,.60,vM.x),4.).rgb); float cz=gs(length((vec2(abs(vU.x-.5),vU.y)-vec2(.105,.335))*vec2(1.,.9)),.085); alb=mix(alb,sk0*dot(alb,lw)/dot(sk0,lw)*vec3(1.03,.985,.98),.62*cz*fc*flesh); }      // make-up from the photograph, toned down
      { float fh=smoothstep(.27,.20,vU.y), bl2=ns(vU*46.+sd0*17.)*.6+ns(vU*105.+sd0*5.)*.4; vec3 z=mix(vec3(1.),vec3(1.07,.90,.88),clamp(ck*.45+ns0*.7,0.,1.)*mix(1.,.45,vG)); z*=mix(vec3(1.),vec3(1.03,1.02,.92),fh); z*=mix(vec3(1.),mix(vec3(.965,.95,.95),vec3(1.03,1.03,1.03),bl2),mix(1.,.5,vG)); z*=1.-.025*sf*smoothstep(.55,.2,p2)*nr2; alb*=mix(vec3(1.),z,flesh*fc); }
      if(fc<1.){ float k3=flesh*(1.-fc); vec3 n_1=n; n=pelt(n,vP,vB,px,k3); dn+=n-n_1; alb=tone(alb,vB,sd0,px,k3); }
      if(male>.5){ float jx=abs(vU.x-.5), zone=smoothstep(.365,.395,vU.y)*smoothstep(.505,.465,vU.y)*smoothstep(.20,.15,jx)*(1.-smoothstep(.010,.0,abs(vU.y-.405)-.012)*smoothstep(.065,.050,jx)); zone=max(zone,smoothstep(.372,.380,vU.y)*smoothstep(.396,.390,vU.y)*smoothstep(.055,.045,jx)); float den=.35+.65*fract(sd0*7.7); vec2 g=vU*560., id=floor(g), r=vec2(h2(id+3.),h2(id+8.)); float dot_=step(.35,h2(id+21.))*smoothstep(.34,.12,length(fract(g)-.25-.5*r)); zone*=flesh*den; alb*=mix(vec3(1.),vec3(.80,.83,.87),zone*.75); alb*=1.-.48*dot_*zone*(1.-smoothstep(.0004,.0014,px)); }
      float lip=smoothstep(.035,.0,abs(vU.y-.405))*smoothstep(.075,.055,abs(vU.x-.5)), tz=max(smoothstep(.13,.03,abs(vU.x-.5))*smoothstep(.36,.22,vU.y),smoothstep(.030,.008,length((vU-vec2(.5,.335))*vec2(1.,.7))));
      if(lip>.01){ float gv=ns(vec2(vU.x*620.,vU.y*70.))*.65+ns(vec2(vU.x*1300.,vU.y*120.+5.))*.35; n=relief(n,vP,-smoothstep(.55,.15,gv)*.00022*lip*(1.-smoothstep(.0005,.0018,px))); alb*=mix(1.,.86+.24*gv,lip); }
      r1=mix(.60,.44,smoothstep(.02,.22,q.z)); r1=mix(r1,.43,tz*.7); r1=mix(r1,.33,lip); r1=mix(.58,r1,fc)+((ns(vU*430.+sd0*7.)-.5)*.16*nr2+(ns(vU*70.)-.5)*.12)*(1.-lip)*fc;
      float inM=0., hb=textureLod(uManH,vec3(vU,vM.x),4.6).a, ux=abs(vU.x-.5), cv=(1.-.34*smoothstep(.10,.75,hb)*fc)*(1.-.30*fc*gs(length((vec2(ux,vU.y)-vec2(.040,.268))*vec2(1.,1.3)),.022))*(1.-.26*fc*gs(vU.y-.437,.010)*smoothstep(.055,.02,ux))*(1.-.30*fc*gs(vU.y-.358,.010)*smoothstep(.045,.015,ux))*(1.-.30*fc*gs(vU.y-.4045,.0022)*smoothstep(.070,.05,ux));      // small shadows: hairline, sockets, below nose and lip, between the lips
      if(vU.x<.19&&vU.y>.62&&abs(vM.x-13.)>.5){ alb=lin(texture(uManH,vec3(vU,vM.x)).rgb)*.55; flesh=.05; rough=r1=.55; f0=.015; n=Ng; dn=vec3(0.); inM=1.; }      // inside of the mouth
      thin=smoothstep(.055,.03,length((vec2(min(vU.x,1.-vU.x),vU.y)-vec2(.250,.365))*vec2(1.3,1.)))*.8+smoothstep(.03,.0,length(vU-vec2(.5,.345)))*.10;
      occ=mix(1.,.40,smoothstep(.15,.95,-Ng.y)*smoothstep(1.68,1.60,vB.y))*mix(1.,mix(.84,1.,smoothstep(1.50,1.60,vB.y+max(0.,-vB.z)*.3)),smoothstep(1.41,1.48,vB.y))*cv; if(inM>.5) occ=.10; } }
  else if(m==2){ vec4 t=texture(uMan,vec3(vU,vM.x)); vec3 q=texture(uManN,vec3(vU,vM.x)).xyz; alb=lin(t.rgb); float g=dot(alb,vec3(.3,.55,.15)); vec3 ng=n; n=bump(n,vP,vU,vec3(q.xy,.95),1.); rough=mix(.85,.42,q.z); wrap=mix(.26,.12,t.a);
    vec3 skin=SK[int(vM.x+.5)]; if(skin.r<.01) skin=lin(textureLod(uManH,vec3(.5,.60,vM.x),4.).rgb);
    int pt=int(vW.x+.5), tp=int(vW.y+.5), tr=int(vW.z+.5)+8; if(tr==8) tr=16; if(pt==3&&vB.y>.45) pt=2; bool p5=abs(vM.x-5.)<.5&&tp==9; if(p5&&pt==0&&abs(vB.x)<.2&&vB.y>1.1&&vB.y<1.5) pt=1; if(p5&&abs(vB.x)>.21&&vB.y>.75&&pt>0) pt=0; if(vM.x<.5&&pt==0&&abs(vB.x)<.2&&vB.y>1.15) pt=1; if(p5&&pt==0&&vB.y>1.){ vec3 lw=vec3(.3,.55,.15); alb=mix(skin,alb,smoothstep(.5,.85,dot(alb,lw)/dot(skin,lw))); } int st=pt==1?tp:pt==2?tr:pt==3?(vM.x<.5||abs(vM.x-6.)<.5?0:24):0; bool fem=vG>.5; float bare=0., rim=0., nk=0., ax=abs(vB.x), rn=fract(vM.z*13.7);
    if(pt==0&&(tp==6||tp==9)&&vB.y>1.&&!fem){ float k=1.-smoothstep(.33,.47,ax); alb=mix(alb,skin,k); n=normalize(mix(n,ng,k*.75)); rough=mix(rough,.55,k); wrap=mix(wrap,.28,k); }
    if(pt==0&&vB.y>.9&&(abs(vM.x-7.)<.5||abs(vM.x-15.)<.5||abs(vM.x-11.)<.5||abs(vM.x-5.)<.5)){ float k=1.-smoothstep(.47,.54,ax); alb=mix(alb,skin,k); n=normalize(mix(n,ng,k)); rough=mix(rough,.55,k); wrap=mix(wrap,.28,k); }      // arms that a sleeve hid in the photograph
    if(abs(vM.x-4.)<.5&&pt==2&&vB.y>1.25&&ax<.12) pt=1;
    if(abs(vM.x-4.)<.5&&pt==1&&vB.z>0.&&vB.y<1.365){ float q4=length(vec2(ax/.101,(vB.y-1.405)/.075)); if(q4<1.3) t.a=1.; if(q4<.87){ alb=skin; n=ng; } }
    if(abs(vM.x-4.)<.5&&pt==1&&vB.z>0.) t.a*=smoothstep(.86,.875,length(vec2(ax/.101,(vB.y-1.405)/.075)));      // no scraps of the old collar on the skin
    if((pt==2||pt==1)&&vB.y>.12){ vec3 lw=vec3(.3,.55,.15); alb=mix(alb,skin*clamp(1.+(pt==1?.1:.4)*(dot(alb,lw)/dot(skin,lw)-1.),.78,1.15),.85*(1.-smoothstep(.2,.7,t.a))*smoothstep(1.25,1.7,alb.r/max(alb.b,.004))); }      // legs as brown as the arms
    { float w=max(fwidth(t.a)*1.2,.04); t.a=mix(t.a,clamp((t.a-.5)/w+.5,0.,1.),uNear2); if(pt<3&&tp!=0&&t.a<.98&&alb.g>alb.r*.92&&st!=7) alb=skin; }
    float ta0=t.a; if(p5&&pt==1) t.a=1.;
    if(vM.x<.5&&pt<2){ if(pt==1){ t.a=1.; bare=max(smoothstep(.415,.42,ax),smoothstep(1.,-1.,neck0(vB)/max(fwidth(neck0(vB)),.004))*step(1.2,vB.y)*step(ax,.2)); n=normalize(mix(n,ng,.85)); } else if(t.a<.5&&alb.b<alb.g*.95) alb=mix(alb,skin,.85*(1.-smoothstep(.50,.60,ax))); }
    if(pt==1){ float sl=ax-(fem?.140:.168)-max(0.,(fem?1.36:1.38)-vB.y)*(fem?2.2:.5), e=.0062, wide=0.; if(fem) sl=max(sl,ax-.235); float b0=bare;
      for(int pass=0;pass<2;pass++){ if(pass==1){ wide=bare; bare=b0; e=max(.0005,length(fwidth(vB))*.8); }
      if((tp==6||tp==9)&&vM.x>.5){ bare=smoothstep(-e,e,sl); float sh=fem?1.40:1.47; bare=max(bare,smoothstep(-e,e,ax-mix(fem?.15:.195,fem?.105:.125,smoothstep(sh-.16,sh,vB.y)))*step(sh-.13,vB.y)); vec2 u=vec2(ax/(fem?.092:.088),(sh+.055-vB.y)/mix(.05,fem?.135:.125,smoothstep(-.05,.01,vB.z))); bare=max(bare,smoothstep(1.03,.97,length(u))); if(vB.y>sh+.05&&ax<.09) bare=1.; }
      if(fem&&((tp==4&&abs(vM.x-3.)>.5)||tp>7)){ float hem=1.125+.0012*sin(vB.x*40.); bare=max(bare,smoothstep(e,-e,vB.y-hem)); if(vB.y<WT[int(vM.x+.5)]-.035){ st=tr; bare=0.; wide=0.; } }
      } if(vM.x<.5) wide=max(wide,smoothstep(.09,-.02,neck0(vB))*step(1.2,vB.y)*step(ax,.2)); rim=clamp(wide*2.,0.,1.)*(1.-bare)*step(.01,wide);
      }

    if(st!=0&&st!=16){                                             // party clothes: the folds stay, colour and pattern are new. Patterns lie on the body, so they run on over every seam
      vec3 ho=alb; vec3 m0=lin(textureLod(uMan,vec3(vU,vM.x),5.5).rgb); float fold=clamp(g/(dot(m0,vec3(.3,.55,.15))+.004),.35,1.7), sd=vM.z*37.; vec3 c=vTint; vec2 b=vB.xy-vec2(0.,1.28); float front=vB.z;
      if(st==2){ c=vTint*.12+vec3(.027); bool pr=abs(vM.x-13.)<.5||abs(vM.x-9.)<.5||abs(vM.x-7.)<.5||abs(vM.x-12.)<.5||vM.x>14.5; fold=pr?1.:mix(1.,clamp(fold,.75,1.3),.45); n=normalize(mix(n,ng,pr?1.:.25)); }                                   // plain black, a trace of colour

      else if(st==3){ fold=mix(1.,clamp(fold,.7,1.3),.4); rough=.68; f0=.035; float k=abs(vM.x-7.)<.5?.9:fract(sd*.73), sl=ax-.17-max(0.,1.38-vB.y)*.5, se=clamp(sl/max(fwidth(sl),.0008)+.5,0.,1.); vec3 c2=dot(c,vec3(1.))>1.?vec3(.03,.05,.16):vec3(.62); if(k<.4){ if(sl<0.&&ax<.147) c=mix(c,c2,smoothstep(.46,.5,abs(fract(vB.x*8.5+.25)-.5)*2.)); if(sl>=0.) c=mix(c,c2,.0); } else if(k<.7){ if(sl<0.&&abs(vB.y-1.24)<.045) c=c2; } else c=mix(c,c2,se); if(sl>.075) c=mix(c2,c,.15); n=normalize(mix(n,ng,1.)); fold=1.; }      // football shirt: stripes, a hoop or plain with other sleeves
      else if(st==4){ float k=dot(n,v); c=mix(vec3(.36,.33,.31),.12+.5*hue(k*.5+vB.y*.3+sd),.06); rough=.34; f0=.16; }                         // iridescent foil
      else if(st==5){ c=vec3(.028); fold=clamp(fold,.7,1.2); float y=vB.y+abs(vB.x)*.25; if(abs(y-1.24)<.022||abs(y-1.15)<.012||(abs(vB.x)>.24&&abs(abs(vB.x)-.40)<.02)){ c=vec3(.42); f0=.10; vec3 vv=v; c+=2.2*vec3(1.)*pow(max(dot(n,vv),0.),2.)*.12; } }      // black with reflective stripes
      else if(st==6||st==9||st==8){ c=st==6&&dot(c,vec3(1.))<.1?vec3(.026):c*.85; fold=mix(1.,clamp(fold,.8,1.2),st==8?0.:.25); n=normalize(mix(n,ng,st==8?.45:1.)); if(st==6) fold=1.; if(vM.x<.5) fold=1.; rough=.8; float rb=(vM.x<.5&&ax>.17?vB.z:vB.x)*520., w=fwidth(rb); if(st!=8) c*=1.-.22*(.5+.5*sin(rb))*(1.-smoothstep(.8,2.5,w));  }      // ribbed tank, cropped top, small tee with contrasting edges
      else if(st==7){ vec2 q=vU*150.; q=vec2(q.x+q.y,q.x-q.y)*.7071; vec2 e=abs(fract(q)-.5), w2=fwidth(q); float net=max(smoothstep(.36-w2.x,.42+w2.x,e.x),smoothstep(.36-w2.y,.42+w2.y,e.y)); net=mix(net,.42,smoothstep(.35,1.1,max(w2.x,w2.y))); float bra=step(1.17,vB.y)*step(vB.y,1.30)*step(abs(vB.x),.19); net=max(net,bra); nk=net; c=mix(skin,vec3(.010),net); fold=mix(1.,clamp(fold,.7,1.3),net); rough=mix(.5,.8,net); wrap=mix(.28,.1,net); }      // fishnet over a black top
      else if(st==1){ fold=clamp(fold,.7,1.35); rough=.45; f0=.045; }                                  // tight, slightly shiny
      else if(st==17) c=vec3(.027,.028,.031);                                                          // black trousers
      else if(st==18){ float a=ns(vB.xy*11.+vB.z*7.+sd), b2=ns(vB.zy*14.+5.+sd); c=a>.56?vec3(.018,.022,.014):b2>.56?vec3(.10,.085,.05):a<.34?vec3(.13,.13,.085):vec3(.045,.055,.028); }      // camouflage
      else if(st==19){ c=vec3(.010); rough=.20; f0=.07; }                                              // vinyl
      else if(st==20) c=vTint*.8;
      else if(st==22||st==23){ float f=ns(vB.xy*vec2(9.,3.)+sd), th=smoothstep(.16,.03,abs(ax-.11))*step(0.,vB.z)*smoothstep(.35,.6,vB.y); c=st==22?mix(vec3(.13,.19,.29),vec3(.42,.50,.60),clamp(.18*f+.55*th+.22,0.,1.)):mix(vec3(.018),vec3(.085,.086,.092),clamp(.4*f+.5*th,0.,1.)); c*=.88+.12*ns(vB.xy*420.); fold=mix(1.,clamp(fold,.6,1.4),.5); rough=.85; if(vB.y<.075) c*=.7; }      // light and washed black denim
      else if(st==24){ c=rn<.72?vec3(.013):alb*1.; fold=rn<.72?clamp(fold,.7,1.3):1.; rough=rn<.72?.38:.7; if(!fem&&vB.y<.028) c=rn<.72?vec3(.02):vec3(.35); }      // chunky black shoes, a few light trainers
      else if(st==21){ c=vec3(.027); if(ax>.10&&abs(abs(vB.z+.02)-.013)<.0055) c=vec3(.42); }                         // track pants
      float cl=smoothstep(.25,.75,t.a); alb=mix(alb,c*fold,cl); rough=mix(.6,rough,cl); if(bare>0.){ ho=mix(skin,ho,smoothstep(.45,.8,dot(ho,vec3(.3,.55,.15))/dot(skin,vec3(.3,.55,.15)))); alb=mix(alb,p5&&ta0<.3&&vB.y<1.2?ho:skin,bare*cl); rough=mix(rough,.55,bare); wrap=mix(wrap,.28,bare); n=normalize(mix(n,ng,bare*cl*.75)); if(!fem&&vB.z<.02){ float hp=gs(length(vec2(vB.x*.7,vB.y-1.495)),.055)*bare; n=normalize(mix(n,normalize(vN)*.35+vec3(0.,.25,0.)+normalize(vec3(v.x,0.,v.z))*.4,hp)); rough=mix(rough,.85,hp); } } }
    else if(st==16&&vB.y<.46){ float cl=t.a; alb=mix(alb,vec3(.022),cl); rough=mix(rough,.35,cl); } 
    // close up: folds and weave in cloth, small unevenness, belly and back in skin
    float px=length(fwidth(vB)), near=1.-smoothstep(.0035,.011,px); float cw=pt==0?0.:pt==3?0.:(st==0||st==16?t.a:smoothstep(.25,.75,t.a))*(1.-bare); if(st==7) cw=0.; if(st==0||st==16) alb+=vec3(.016,.0165,.018)*cw*(1.-smoothstep(.0,.06,dot(alb,vec3(.3333))));
    if(abs(vM.x-2.)<.5&&pt==1&&vB.z>0.) n=normalize(mix(n,ng,.85*smoothstep(1.36,1.33,vB.y)));      // no emblem on the chest
    if(near>0.){ float H=0.;
      if(cw>0.&&pt==1){ float arm=smoothstep(.17,.24,ax-max(0.,1.38-vB.y)*.25), loose=st==0||st==16?.45:st==2?1.:st==3?.8:st==5?.85:fem?.22:.75; vec2 q=vec2(ax*6.5+vB.y*5.+vB.z*3.+rn*3.,vB.y*10.-ax*8.+vM.z*31.);
        float tq=fall(vB,fem?.07:0.,vM.z*31.); H=(mix(tq,ridge(vec2(ax*21.+vB.z*6.,vB.z*8.+vB.y*6.+vM.z*9.))*.0042,arm))*loose; vall=mix(1.,mix(.58,1.08,smoothstep(0.,.0110*loose,H)),cw*near*(fem&&st!=0?.5:1.)); }
      else if(cw>0.){ float kn=smoothstep(.14,.02,abs(vB.y-.50)), an=smoothstep(.34,.08,vB.y), hip=smoothstep(.72,.88,vB.y); H=(ridge(vec2((vB.x+vB.z)*7.+vM.z*13.,vB.y*22.+vB.z*9.))*(.0010+.0060*an+.0030*kn)+ridge(vec2(ax*16.+vB.y*7.,vB.y*9.-ax*12.+vM.z*7.))*(.0012+.0028*hip))*(tr==16?.35:1.); }
      if(cw>0.&&st!=4){ float e2=.0011+px*.6, w0=WT[int(vM.x+.5)], seam=pt==1?gs(vB.z+.012,e2)*smoothstep(.10,.13,ax)*smoothstep(.40,.30,ax)+gs(vB.y-w0-.024,e2)*step(ax,.24)*(1.-bare):pt==2?gs(vB.z+.010,e2)*smoothstep(.055,.085,ax)*step(vB.y,w0-.05)+gs(vB.y-.115,e2)*.8:0.; float dt2=1.-smoothstep(.0012,.0035,px); H-=.0011*seam*dt2; vall*=1.-.38*seam*dt2; if(pt==1){ float st1=gs(abs(vB.y-w0-.024)-.0032,.0006)*step(.45,fract((vB.x+vB.z)*300.))*(1.-smoothstep(.0003,.0009,px)); alb*=1.+.5*st1*step(ax,.24); } }      // seams: sides, shoulders, hem with its row of stitches
      n=relief(n,vP,H*cw*near*1.5); alb*=vall; if(uNear2>.5&&cw>0.&&st!=4){ vec2 cq=vec2(vB.x+vB.z*.8,vB.y); float g1=n3(vB*900.)*.6+ns(cq*1500.)*.4, g2=n3(vB*37.+rn*9.)*.6+n3(vB*95.)*.4, d1=1.-smoothstep(.0006,.0022,px), cr=ridge(cq*vec2(46.,30.)+vec2(ns(cq*18.)*2.5,rn*7.)); n=relief(n,vP,(g1*.00014*d1+cr*cr*.00045*(1.-smoothstep(.001,.004,px)))*cw); alb*=mix(1.,(.86+.28*g1),cw*d1)*mix(1.,.84+.32*g2,cw); rough=st==1||st==19?rough:min(1.,max(rough,.80)+(g2-.5)*.14*cw); }
      float w1=1.-smoothstep(.00018,.00055,px); if(cw>0.&&w1>0.){ float wv=(st==22||st==23)?sin((vB.x+vB.z)*2600.+vB.y*3400.):sin(vB.x*2300.+vB.z*2300.)*sin(vB.y*2300.); alb*=1.+.12*wv*w1*cw*(.6+.8*ns(vB.xy*90.+vB.zy*60.)); }
      float sk=1.-cw; if(pt==1&&fem&&bare>.5){ float na=length(vec2(vB.x,(vB.y-1.045)*.62))/.0075; float fr=smoothstep(.0,.04,vB.z), bk=smoothstep(-.02,-.06,vB.z), mid=exp(-vB.x*vB.x/.00016); H=(-.0035*exp(-na*na)*fr-.0022*mid*fr*smoothstep(1.0,1.07,vB.y)-.0045*exp(-vB.x*vB.x/.0004)*bk+.0014*exp(-pow((ax-.045)/.02,2.))*(fr*.5+bk)); n=relief(n,vP,H*bare); alb*=1.-.62*exp(-na*na*1.4)*fr*bare; alb*=1.-.10*mid*(fr+bk)*bare; }
      if(sk>.01&&pt!=3){ float s2=ns(vB.zy*150.+vB.x*90.); alb=mix(alb,alive(vB,alb,fract(vM.z*5.17),px),sk*near); rough=mix(rough,.50+.12*s2,sk*.7);
        if(pt==1&&bare>.3){ float yc=(fem?1.393:1.463)+(ax-.018)*.17+.010*sin((ax-.018)*36.), fr=smoothstep(-.01,.045,vB.z), nt=length(vec2(vB.x,(vB.y-(fem?1.404:1.474))*.8)); n=relief(n,vP,fr*bare*near*(smoothstep(.012,.03,ax)*smoothstep(.185,.13,ax)*(.0024*gs(vB.y-yc,.0125)-.0015*gs(vB.y-yc-.026,.016))-.0028*gs(nt,.016))); } }
    }
    flesh=st==7?1.-nk:pt==3?0.:1.-cw;
    float hd=pt==0?smoothstep(.50,.56,ax):0.; if(hd>0.){ vec3 lw=vec3(.3,.55,.15), b4=HANDM[int(vM.x+.5)], t0=lin(t.rgb); float k=pow(clamp(dot(t0,lw)/max(dot(b4,lw),.01),.66,1.3),1.3); k=mix(1.,k,abs(vM.x-5.)<.5?.06:.30); vec3 tn=clamp(t0/max(b4,vec3(.01)),.6,1.5); alb=mix(alb,skin*k*mix(vec3(1.),tn/max(dot(tn,lw),.01),.12),hd); n=normalize(mix(ng,bump(ng,vP,vU,vec3(q.xy,.95),1.7),hd)); rough=mix(rough,.52-.16*smoothstep(1.05,1.35,k),hd); }
    if(pt!=3){ vec3 lw=vec3(.3,.55,.15); float q=dot(alb,lw)/dot(skin,lw); alb=mix(alb,skin*pow(clamp(q,.05,3.),.72),.72*(1.-hd)*flesh*smoothstep(1.2,1.6,alb.r/max(alb.b,.004))*smoothstep(.1,.3,q)); }      // hand, arm, shoulder, belly and legs are the skin of one person, although they come from different photographs
    if(uNear2>.5&&flesh>.01&&st!=7){ vec3 n_1=n; n=pelt(n,vP,vB,px,flesh*(1.+.5*hd)); dn+=n-n_1; alb=tone(alb,vB,fract(vM.z*5.17),px,flesh); }
    if(fem&&pt<2&&st!=7){ vec3 lw=vec3(.3,.55,.15); float s5=fract(vM.z*5.17); alb=mix(alb,uNear2>.5?tone(alive(vB,skin,s5,px),vB,s5,px,1.):skin,flesh*smoothstep(1.17,1.22,vB.y)*smoothstep(.26,.21,ax)); }      // throat, chest and shoulders: one skin
    wrap=mix(wrap,.06,1.-flesh); f0=mix(f0,.028,flesh);
    occ=mix(1.,mix(1.,.40,smoothstep(.15,.95,-Ng.y)*smoothstep(1.2,1.4,vB.y))*mix(1.,mix(.84,1.,smoothstep(1.50,1.60,vB.y+max(0.,-vB.z)*.3)),smoothstep(1.41,1.48,vB.y)),flesh*step(ax,.2));
    if(pt==4){ alb=vec3(.50,.40,.24)*(.8+.4*ns(vB.xy*300.)); rough=.26; f0=.5; flesh=0.; cw=0.; n=ng; dn=vec3(0.); }
    if(rim>0.&&cw>0.){ alb*=1.-.22*rim*cw; n=relief(n,vP,rim*.0011*cw*(1.-smoothstep(.0015,.005,px))); }      // the edge is bound: a narrow raised band
    if(cw>0.&&st!=4&&st!=1&&st!=19){ float nv=1.-max(dot(n,v),0.); alb*=1.+1.1*nv*nv*nv*cw; }      // soft fibres catch light at the edge
  }      // colourless spots beside the skin belong to the cloth too
  else if(m==8){ alb=vec3(.014); rough=.62; if(abs(vU.y-.86)<.012){ alb=vec3(.3); rough=.3; f0=.4; } alb*=.85+.3*h2(floor(vB.xy*700.)); }      // crossbody bag
  else if(m==9){ alb=vec3(.012); rough=.10; f0=.10; vec3 R=reflect(-v,n); alb+=(.012+.10*pow(1.-max(dot(n,v),0.),2.))*.45*hue(dot(n,v)*.8+vM.z*3.+vU.y*.25); alb+=.05*smoothstep(.1,.6,R.y); }
  else if(m==12){ alb=vec3(.016); rough=mix(.32,.75,step(.5,vU.y)); f0=.05; } else if(m==13){ alb=vec3(.013); rough=.45; f0=.05; if(abs(vU.y-.5)>.0&&fract(vU.x*46.)<.0) alb*=2.; }      // belt
  else if(m==14){ alb=vec3(.40); rough=.28; f0=.6; }
  else if(m>9){ alb=vec3(.42)*(.55+.45*sin(vU.x*260.)); rough=.24; f0=.65; }
  else if(m==5){ alb=mix(vec3(.055,.022,.006),vec3(.012,.04,.012),step(.5,fract(vM.z*3.7))); if(vU.y>.24&&vU.y<.52) alb=vec3(.42,.38,.28); rough=.22; f0=.05; wrap=.35; }
  else if(m==6){ alb=vec3(.012); rough=.3; } else if(m==7){ alb=vec3(.01); rough=.2; }
#endif
  if(abs(vM.x-6.)<.5||abs(vM.x-10.)<.5||abs(vM.x-13.)<.5) alb=mix(alb,alb*vec3(.97,1.05,1.50),flesh);      // three photographs were taken in warm light: skin instead of orange
  float ao=smoothstep(.1,1.5,vY)*.8+.2;
#ifndef HAIR
  if(uNear2>.5&&flesh>.01&&eye<.5&&m<3){ vec3 sk1=SK[int(vM.x+.5)]; if(sk1.r<.01) sk1=lin(textureLod(uManH,vec3(.5,.60,vM.x),4.).rgb); float hi=max(uAmbL.r,max(uAmbL.g,uAmbL.b)), lo=min(uAmbL.r,min(uAmbL.g,uAmbL.b)), satL=smoothstep(.35,.85,1.-lo/max(hi,1e-4))*smoothstep(.0,.05,hi); alb.r*=mix(1.,pow(clamp(alb.g/max(sk1.g,.01),.6,1.4),.42),flesh*satL); }      // under coloured lamps only one channel carries light: it gets the drawing of the skin that otherwise lives in green
#endif
  vec3 col=vec3(0.); bool fine=uNear2>.5&&(m==0||m==2); float fl=smoothstep(0.,.98,flesh);
  if(!fine) col=lit(vP,n,v,alb,rough,f0,mix(vec3(wrap),vec3(.30,.13,.08),flesh),ao);
#ifndef HAIR
  if(fine){ S s; s.p=vP; s.v=v; s.alb=alb; s.n=n; s.d=normalize(n-dn*.9*fl); s.cav=occ; s.b=normalize(mix(Ng,n,.5)); s.ao=ao*occ; s.sss=mix(.05,.75,fl); s.thin=thin; s.fuzz=mix(m==2&&rough>.55?.012+.10*dot(alb,vec3(.333)):0.,.014,fl); s.f0=mix(f0,.028,fl); s.r1=mix(rough,m==0?r1:.56,fl); s.r2=s.r1*mix(1.,.72,fl); s.wrap=mix(vec3(wrap),vec3(.24,.11,.07),fl); vec3 c;
    if(eye>.5){                                                    // wet eye: clear cornea over a deeper iris, shaded by the lid; close by it turns to whoever stands in front
      vec3 tx=dFdx(vP), ty=dFdy(vP); vec2 ux=dFdx(vU), uy=dFdy(vU); vec3 aa=cross(ty,Ng), bb=cross(Ng,tx), Tu=aa*ux.x+bb*uy.x, Tv=aa*ux.y+bb*uy.y; float iq=inversesqrt(max(max(dot(Tu,Tu),dot(Tv,Tv)),1e-14)); vec2 off=vec2(dot(v,Tu),dot(v,Tv))*iq;
      vec2 u=vU; float e2=length(u-ec), iris=smoothstep(.0175,.0150,e2); u-=off*.0042*iris;
      s.alb=lin(texture(uManH,vec3(u,vM.x)).rgb); float white=smoothstep(.0155,.0185,e2); s.alb=mix(s.alb*1.05+vec3(.012,.008,.005),mix(vec3(.60,.55,.52),s.alb,.35*smoothstep(.040,.022,e2))*vec3(.60,.565,.55),white); float dy=(ec.y-vU.y)/.030, dx=abs(vU.x-ec.x)/.036; s.ao=mix(.30,1.,smoothstep(.62,.12,dy))*mix(.72,1.,smoothstep(1.1,.6,dx)); s.alb*=s.ao;
      s.r1=.09; s.r2=.16; s.f0=.02; s.wrap=vec3(.35,.28,.25); s.thin=0.; s.fuzz=0.; vec3 dim=mix(vec3(.72,.70,.70),vec3(.82,.79,.77),white)*mix(.16,1.,smoothstep(.0044,.0062,length(u-ec)))*mix(1.,.62,smoothstep(.0118,.0158,e2)*(1.-white)); c=light(s); float mc=max(c.r,max(c.g,c.b)); c*=mix(dim,vec3(1.),smoothstep(1.4,3.2,mc))/(1.+.85*min(mc,1.6)); }
    else c=light(s)*mix(1.,abs(vM.x-5.)<.5?.85:abs(vM.x-2.)<.5?.12:.4,hrG);
    col=c; }
#endif
  col=rolloff(col*mix(1.,.80,flesh*uNear2),mix(.6,1.05,flesh)); { float nv=dot(n,v), rim=pow(1.-max(nv,0.),3.)*smoothstep(-.30,-.05,nv); col+=uMoonC*rim*max(dot(n,uMoon)+.35,0.)*(.35+.9*max(-dot(v,uMoonF),0.))*.55*ao*rk; }   // faint rim from the sky
  if(m==7) col=mix(vec3(.10,.13,.18),vec3(.30,.36,.42),step(.5,fract(vU.y*5.+.2))*step(.14,vU.x)*step(vU.x,.86));
  o=vec4(enc(fogged(col,vP)),a);
}`;
  // the one figure in full detail: photographs at full size, light that travels through skin, wet eyes, single hairs, knitted cotton
  const F_HERO = HEAD + LIGHTS + LIT + HSHAPE + `
in vec3 vP,vN,vTint,vB,vK; in vec2 vU,vT; flat in vec3 vM,vW; in float vY; flat in float vG; uniform sampler2DArray uHero; uniform vec4 uEyeL,uEyeR; uniform float uA2C; out vec4 o;
float h2(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float ns(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+1.),f.x),f.y); }
vec3 relief(vec3 n, vec3 p, float h){ vec3 dx=dFdx(p), dy=dFdy(p), a=cross(dy,n), b=cross(n,dx); float d=dot(dx,a); vec3 g=(d<0.?-1.:1.)*(dFdx(h)*a+dFdy(h)*b); float l=length(g), m=abs(d)*1.2; if(l>m) g*=m/l*(1.-smoothstep(1.1,2.2,l/m)); return normalize(abs(d)*n-g); }
// bare skin of the forearm photograph, laid over chest, shoulders and upper arms so that they are as alive as the rest
vec3 skinP(vec2 q){ vec2 a=abs(fract(q*vec2(2.1,1.9)+vec2(.13,.41))*2.-1.); return textureGrad(uHero,vec3(vec2(.075,.63)+a*vec2(.13,.14),0.),dFdx(q)*.54,dFdy(q)*.54).rgb; }
vec3 skinT(vec3 p, vec3 n){ vec3 w=n*n; w*=w; w/=w.x+w.y+w.z; vec3 c=skinP(p.xy)*w.z+skinP(p.zy)*w.x+skinP(p.xz)*w.y; vec3 o=lin(c)*vec3(.97,1.02,1.06); vec2 q=p.xy+p.zy*vec2(.7,.3); float b=ns(q*11.)*.6+ns(q*27.+5.)*.4; o*=mix(vec3(.84,.80,.78),vec3(1.10,1.10,1.09),b); o*=mix(vec3(1.),vec3(1.05,.86,.82),smoothstep(.55,.85,ns(q*17.+40.))*.8);
  float px=length(fwidth(p)); vec2 g=q*210., id=floor(g), r=vec2(h2(id),h2(id+7.)); float fk=step(.80,h2(id+19.))*smoothstep(.34,.10,length(fract(g)-.3-.4*r))*(.35+.65*r.x)*smoothstep(.0022,.0008,px)*smoothstep(.09,.17,abs(p.x)); o*=1.-fk*vec3(.20,.32,.38);      // freckles on the shoulders
  vec2 g2=q*13., i2=floor(g2), r2=vec2(h2(i2+3.),h2(i2+11.)); o*=1.-step(.80,h2(i2+31.))*smoothstep(.024,.012,length(fract(g2)-.15-.7*r2))*vec3(.55,.68,.72); return o; }      // a few moles
float smax(float a, float b, float k){ float h=max(k-abs(a-b),0.)/k; return max(a,b)+h*h*k*.25; }
${SKINL}// a hair: a band of shine at right angles to it, a second coloured one further out, soft light on the head as a whole
vec3 hair(vec3 p, vec3 T, vec3 K, vec3 v, vec3 alb, float root, float jit, float ao){
  float tv=dot(T,v), sv=sqrt(max(1.-tv*tv,0.)); vec3 acc=alb*mix(uGndC,uSkyC,K.y*.5+.5)*ao*root; int n=uN+3;
  for(int i=0;i<9;i++){ if(i>=n) break; vec3 l,c; float sh=1.;
    if(i<uN){ vec3 q=(uA[i]+uB[i])*.5-p; float d2=dot(q,q); l=q*inversesqrt(d2); c=uCol[i]*length(uB[i]-uA[i])*smoothstep(-.1,.45,dot(-l,uDir[i]))/(d2+.05); if(max(c.r,max(c.g,c.b))<.0005) continue; sh=shad(i,p+K*.025,2.6); }
    else if(i==uN){ l=uMoon; c=uMoonC; } else if(i==uN+1){ l=uFireP-p; float d2=dot(l,l); l*=inversesqrt(d2); c=uFireC/(d2+.2); } else { l=vec3(-5.1,2.42,1.)-p; float d2=dot(l,l); l*=inversesqrt(d2); c=vec3(.62,.27,.075)/(d2+.5); }
    float tl=dot(T,l), sl=sqrt(max(1.-tl*tl,0.)), kn=dot(K,l), df=max((kn+.45)/1.45,0.), x=tl+tv; float r1=exp(-pow((x+.09+jit)/.13,2.)), r2=exp(-pow((x-.16+jit)/.22,2.)), bk=pow(max(dot(-l,v),0.),6.);
    acc+=c*sh*ao*(alb*(df*(.35+.65*sl)*root)*.95+(vec3(.045)*r1+alb*.55*r2)*sl/(1.+.5*max(c.r,max(c.g,c.b)))*smoothstep(-.35,.35,kn)*mix(.4,1.,root)+alb*bk*1.1*root); }
  return acc; }
void main(){
  int m=int(vM.y+.5), pt=int(vW.x+.5); if(m==2&&pt==1&&abs(vB.x)>.48) pt=0; vec3 v=normalize(uEye-vP), n=normalize(vN), ng=n; float a=1.; vec3 col; S s; s.p=vP; s.v=v; s.b=ng; s.thin=0.; s.fuzz=0.; s.sss=1.; s.f0=.028; s.ao=1.;
  if(m==20){ if(pt==8){ s.alb=vec3(.035,.018,.010); } else { s.alb=lin(textureLod(uHero,vec3(vU,2.),1.5).rgb); if(pt==60) s.alb=vec3(.12,.06,.032); else if(pt==200) s.alb=vec3(.42,.28,.15); else { float j=fract(float(pt)*.618); s.alb=mix(s.alb,vec3(dot(s.alb,vec3(.35,.5,.15))),.30)*mix(vec3(.62,.58,.54),vec3(1.42,1.40,1.34),j)*mix(.85,1.15,vT.x); } }
    float root=pt==8||pt==60||pt==200?1.:mix(.30,1.,smoothstep(-.05,.75,vT.x)); col=hair(vP,n,normalize(vK),v,s.alb,root,(fract(float(pt)*.377)-.5)*.10,1.); a=vT.y; if(pt==200) a*=.6; float dz=fract(52.9829189*fract(dot(gl_FragCoord.xy+float(pt)*vec2(7.13,3.77),vec2(.06711056,.00583715)))); if(pt!=8&&pt!=60){ if(a<dz) discard; a=1.; } else a=min(1.,a*1.2); }      // thin hairs: some pixels full, some not. Many of them then really add up
  else if(m==0){
    vec2 ec=vU-vec2(.262,.932); float er=length(ec);
    if(vU.y>.80&&er<.052){                                         // eye: clear cornea over a deeper iris, wet, shaded by the lid
      vec4 E=vB.x>0.?uEyeL:uEyeR; vec3 tx=dFdx(vP), ty=dFdy(vP); vec2 ux=dFdx(vU), uy=dFdy(vU); vec3 aa=cross(ty,n), bb=cross(n,tx); vec3 Tu=aa*ux.x+bb*uy.x, Tv=aa*ux.y+bb*uy.y; float q=inversesqrt(max(max(dot(Tu,Tu),dot(Tv,Tv)),1e-12)); vec2 off=vec2(dot(v,Tu),dot(v,Tv))*q; float iris=smoothstep(.0175,.0150,er); vec2 u=vU-off*.0042*iris;
      s.alb=lin(texture(uHero,vec3(u,2.)).rgb); float white=smoothstep(.0155,.0185,er); s.alb=mix(s.alb*s.alb*1.1+s.alb*.06,s.alb*vec3(.46,.425,.41),white); float dy=(vB.y-E.y)/E.w, dx=abs(vB.x-E.x)/E.w; s.ao=mix(.30,1.,smoothstep(.62,.18,dy))*mix(.45,1.,smoothstep(.95,.45,dx)); s.alb*=s.ao;
      s.r1=.09; s.r2=.16; s.f0=.02; s.wrap=vec3(.35,.28,.25); vec3 dim=mix(vec3(.62,.60,.60),vec3(.80,.77,.75),white); dim*=mix(.16,1.,smoothstep(.0044,.0062,length(u-vec2(.262,.932))))*mix(1.,.62,smoothstep(.0118,.0158,er)*(1.-white)); col=light(s); float hl=smoothstep(.5,1.2,max(col.r,max(col.g,col.b))); col*=mix(dim,vec3(1.),hl); }      // black pupil, dark ring round the iris; the glint stays
    else {
      vec4 t=texture(uHero,vec3(vU,2.)); vec3 q=texture(uHero,vec3(vU,3.)).xyz; s.alb=lin(t.rgb); n=bump(ng,vP,vU,vec3(q.xy,.97),1.15); float px=length(fwidth(vB)), nr=1.-smoothstep(.00025,.0011,px);
      if(nr>0.){ vec2 u=vU*vec2(900.,900.); float po=ns(u)*.6+ns(u*2.1+9.)*.4; n=relief(n,vP,-smoothstep(.45,.15,po)*.00007*nr); }
      float hr=0.; { float x=min(vU.x,1.-vU.x); hr=smoothstep(.02,-.05,vU.y-(x<.165?.42-.15*x:x<.225?.395-(x-.165)*1.7:x<.29?.292:x<.345?.285-(x-.29)*1.64:x<.46?.195-(x-.345)*.52:.135)); }
      float lip=smoothstep(.035,.0,abs(vU.y-.405))*smoothstep(.075,.055,abs(vU.x-.5)); s.r1=mix(.58,.41,smoothstep(.02,.22,q.z)); s.r1=mix(s.r1,.36,lip); s.r2=s.r1*.72; s.r1=mix(s.r1,.9,hr); s.r2=mix(s.r2,.9,hr); s.wrap=vec3(.24,.11,.07)*(1.-hr*.4); s.fuzz=.016*(1.-hr); s.sss=.75; n=relief(n,vP,bodyH(vB)*1.15*smoothstep(1.62,1.59,vB.y)); s.b=normalize(mix(ng,n,.5)); s.n=n; s.f0=mix(.028,.012,hr); s.alb*=mix(1.,.62,hr);
      { float k=smoothstep(1.56,1.50,vB.y-max(0.,-vB.z)*.25); n=normalize(mix(n,ng,k)); s.alb=mix(s.alb,skinT(vB,ng)*mix(vec3(1.03),vec3(1.0,.95,.92),ns(vB.xy*14.+vB.zy*9.)),k); s.r1=mix(s.r1,.60,k); s.r2=mix(s.r2,.43,k); }
      float ear=smoothstep(.055,.03,length((vec2(min(vU.x,1.-vU.x),vU.y)-vec2(.250,.365))*vec2(1.3,1.))); s.thin=ear*.8+smoothstep(.03,.0,length(vU-vec2(.5,.345)))*.10; s.ao=mix(1.,.42,smoothstep(.15,.95,-ng.y)*smoothstep(1.66,1.58,vB.y))*mix(.84,1.,smoothstep(1.50,1.60,vB.y+max(0.,-vB.z)*.3)); col=light(s); s.n=n; } }
  else {
    vec4 t=texture(uHero,vec3(vU,0.)); vec3 q=texture(uHero,vec3(vU,1.)).xyz; s.alb=lin(t.rgb); s.n=bump(ng,vP,vU,vec3(q.xy,.97),1.); float ax=abs(vB.x), y=vB.y, px=length(fwidth(vB)), nr=1.-smoothstep(.0004,.0018,px); vec3 skin=skinT(vB,ng); bool cloth=pt==2; s.sss=1.; float cov=0.;
    if(pt==1){ float d=tankD(vB), fo=d<-.004?foldH(vB)*smoothstep(-.004,-.05,d):0., bo=d>-.012?bodyH(vB):0.;
      cov=smoothstep(.0006,-.0006,d); vec3 sk=skin*mix(vec3(1.03,1.03,1.03),vec3(1.0,.95,.92),ns(vB.xy*14.+vB.zy*9.)); sk*=mix(vec3(.50,.40,.36),vec3(1.),smoothstep(0.,.008,d));                                       // the shirt throws a thin shadow on the skin
      float bw=max(.0005,px*1.8), bd=smoothstep(-.0094-bw,-.0094+bw,d), ed=smoothstep(-.0035,.0,d); float side=smoothstep(-.02,.02,abs(ng.x)-abs(ng.z)*1.15)*smoothstep(1.36,1.33,y), rib=(side>.5?vB.z:vB.x)*2450., rw=(1.-smoothstep(.32,.85,px*980.))*abs(side*2.-1.); float H=(.5+.5*sin(rib))*.00055*rw*(1.-bd); H+=bd*.0011-ed*.0016;  H+=bd*.00012*sin((d*3.+vB.y+vB.x)*3600.)*nr; { float sw=max(.0014,px*2.2); H-=.0007*(.0014/sw)*exp(-pow((y-.985)/sw,2.)); }
      vec3 c=vec3(.66,.645,.61)*(1.-.20*(.5-.5*sin(rib))*rw*(1.-bd)); float yv=sin(vB.y*3300.+floor(rib/6.2832)*2.1); c*=1.+.07*yv*nr*(1.-bd); c*=.96+.08*ns(vB.xy*260.); c*=mix(1.,.80,smoothstep(1.10,.95,y)*.5*ns(vB.xy*9.));
      vec3 nc=relief(relief(ng,vP,fo*1.25),vP,H), nk=relief(ng,vP,bo*1.15); if(nr>0.) nk=relief(nk,vP,(ns(vB.xy*2600.+vB.z*1900.)*.6+ns(vB.zy*1300.+vB.x*900.)*.4)*.00006*nr); s.n=normalize(mix(nk,nc,cov)); s.b=normalize(mix(nk,nc,.8*cov)); s.alb=mix(sk,c,cov); cloth=cov>.5; s.r1=mix(.60,.92,cov); s.r2=mix(.43,.9,cov); s.wrap=mix(vec3(.24,.11,.07),vec3(.08),cov); s.fuzz=mix(.016,.035,cov); s.sss=mix(.7,.15,cov); c*=mix(.70,1.06,smoothstep(.0,.0125,fo)); { float sw=max(.0007,px*1.1); c*=1.-.30*cov*min(1.,.0010/sw)*exp(-pow((d+.0100)/sw,2.)); } s.ao=mix(.35,1.,smoothstep(.0,.055,length(vec2(ax-.185,(y-1.33)*.7))))*mix(1.,.84,smoothstep(1.43,1.50,y+max(0.,-vB.z)*.3)*smoothstep(.13,.07,ax)*(1.-cov)); }
    else if(pt==0){ float k=1.-smoothstep(.37,.50,ax); s.alb=mix(s.alb,skin*mix(vec3(1.03),vec3(1.0,.95,.92),ns(vB.xy*14.+vB.zy*9.)),k); s.n=normalize(mix(s.n,ng,k*.7)); s.n=relief(s.n,vP,bodyH(vB)*1.15); s.b=normalize(mix(ng,s.n,.6)); { float ve=rid(vec2(vB.z*62.+ns(vB.xy*26.)*1.7,vB.y*7.)); s.n=relief(s.n,vP,smoothstep(.70,.98,ve)*.0008*(1.-k)*smoothstep(.62,.52,ax)*nr); } if(nr>0.) s.n=relief(s.n,vP,ns(vB.xy*2100.+vB.z*1500.)*.00005*nr); s.r1=mix(.60,.45,min(q.z*3.,1.)); s.r2=s.r1*.72; s.wrap=vec3(.24,.11,.07); s.fuzz=.016; s.sss=.7; }
    else { s.sss=.1; s.r1=pt==3?.55:.88; s.r2=s.r1; s.wrap=vec3(.12); s.fuzz=pt==3?0.:.03; if(pt==2){ float w=1.-smoothstep(.0002,.0007,px); s.alb*=1.+.14*w*sin((vB.x+vB.z)*2600.+vB.y*3400.); s.ao=mix(.55,1.,smoothstep(.985,.93,y)); } }
    col=light(s); }
  float ao=smoothstep(.05,1.2,vY)*.6+.4; col*=ao; { float nv=dot(ng,v), rim=pow(1.-max(nv,0.),3.); if(m!=20) col+=uMoonC*rim*max(dot(ng,uMoon)+.35,0.)*(.35+.9*max(-dot(v,uMoonF),0.))*.4*ao; }
  o=vec4(enc(fogged(col,vP)),a);
}`;
  // single hairs of everybody close by: the points of each hair lie in a table, the ribbon is made here
  const V_STR = HEAD + `
layout(location=6) in vec4 i0; layout(location=7) in vec4 i1; uniform mat4 uVP; uniform sampler2D uPose; uniform highp isampler2D uStr; uniform float uStrK,uPxW,uHairW; uniform vec3 uEye,uHC;
out vec3 vP,vN,vK; out vec2 vT; flat out vec4 vC; out float vY;
void main(){ int K=int(uStrK), id=gl_VertexID, s=id/(2*K), q=id-s*2*K, k=q>>1, per=textureSize(uStr,0).x/K; ivec2 b=ivec2((s%per)*K,s/per);
  ivec4 e0=texelFetch(uStr,b,0), e1=texelFetch(uStr,b+ivec2(1,0),0), e2=texelFetch(uStr,b+ivec2(2,0),0), e3=texelFetch(uStr,b+ivec2(3,0),0), e4=texelFetch(uStr,b+ivec2(4,0),0), e5=texelFetch(uStr,b+ivec2(5,0),0);
  vec3 p=vec3(texelFetch(uStr,b+ivec2(k,0),0).xyz)*1e-4, a=vec3(texelFetch(uStr,b+ivec2(max(k-1,0),0),0).xyz)*1e-4, c=vec3(texelFetch(uStr,b+ivec2(min(k+1,K-1),0),0).xyz)*1e-4, T=normalize(c-a+vec3(1e-6,0.,0.));
  ivec4 bi=ivec4(e2.w&255,(e2.w>>8)&255,e3.w&255,(e3.w>>8)&255); vec4 bw=vec4(ivec4(e4.w&255,(e4.w>>8)&255,e5.w&255,(e5.w>>8)&255))/255.; vC=vec4(vec3(ivec3(e0.w&255,(e0.w>>8)&255,e1.w&255))/255.,fract(float(s)*.6180339)); float w=float((e1.w>>8)&255)*2e-6*uHairW;
  vec4 A=vec4(0.),B=vec4(0.),C=vec4(0.); for(int j=0;j<4;j++){ if(bw[j]<.004) continue; ivec2 t=ivec2(bi[j]*3,int(i0.x)); A+=bw[j]*texelFetch(uPose,t,0); B+=bw[j]*texelFetch(uPose,t+ivec2(1,0),0); C+=bw[j]*texelFetch(uPose,t+ivec2(2,0),0); }
  vec4 P=vec4(p,1.); vP=vec3(dot(A,P),dot(B,P),dot(C,P)); vN=vec3(dot(A.xyz,T),dot(B.xyz,T),dot(C.xyz,T)); vec3 r=normalize(p-vec3(uHC.x,min(uHC.y,p.y+.05),uHC.z)); vK=vec3(dot(A.xyz,r),dot(B.xyz,r),dot(C.xyz,r)); vY=p.y;
  float t=float(k)/float(K-1), sd=(q&1)==0?1.:-1., px=length(uEye-vP)*uPxW; w*=mix(1.,.30,t*t); float ww=max(w,px*.36); vP+=normalize(cross(vN,uEye-vP))*sd*ww; vT=vec2(t,min(1.,w/ww)); gl_Position=uVP*vec4(vP,1.); }`;
  const F_STR = HEAD + LIGHTS + 'in vec3 vP,vN,vK; in vec2 vT; flat in vec4 vC; in float vY; uniform float uShort,uA2C; out vec4 o; vec3 lin(vec3 c){ return c*c*(c*.35+.65); }\n' + F_HERO.slice(F_HERO.indexOf('// a hair:'), F_HERO.indexOf('void main')) + `
void main(){ float a=vT.y, dz=fract(52.9829189*fract(dot(gl_FragCoord.xy+floor(vC.w*97.)*vec2(7.13,3.77),vec2(.06711056,.00583715)))); if(uA2C>.5) a=clamp(a+(dz-.5)*.30,0.,1.); else if(a<dz) discard; if(a<.06) discard;
  vec3 v=normalize(uEye-vP), alb=lin(vC.rgb); float j=fract(vC.w*7.31), rt=mix(.42,1.,smoothstep(-.05,uShort>.5?.75:.35,vT.x)); alb=mix(alb,vec3(dot(alb,vec3(.35,.5,.15))),.18)*mix(vec3(.66,.62,.59),vec3(1.38,1.36,1.32),j)*mix(.88,1.12,vT.x)+vec3(.0085,.0065,.0055);
  vec3 col=hair(vP,normalize(vN),normalize(vK),v,alb,rt,(fract(vC.w*3.77)-.5)*.14,smoothstep(.1,1.4,vY)); o=vec4(enc(fogged(col,vP)),uA2C>.5?a:1.); }`;
  const V_FULL = HEAD + 'out vec2 vQ; void main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); vQ=p; gl_Position=vec4(p*2.-1.,1.,1.); }';
  const RAY = 'uniform vec3 uF,uR,uU; uniform float uAsp; vec3 ray(vec2 q){ return uF*1.2+(q.x-.5)*uAsp*uR+(q.y-.5)*uU; }\n';
  const F_SKY = HEAD + RAY + `in vec2 vQ; uniform sampler2D uSky; uniform vec3 uFog,uMoon,uMoonF; uniform float uSkyRot,uFlip; out vec4 o;
void main(){ vec3 d=normalize(ray(vQ)); d.y*=uFlip; float az=atan(d.x,-d.z)/6.2831853+uSkyRot, th=acos(clamp(d.y,-1.,1.))/3.14159265/.52;
  vec2 u=vec2(az,min(th,.995)); vec3 c=textureGrad(uSky,u,vec2(fwidth(d.x)*.16,0.),vec2(0.,fwidth(d.y)*.3)).rgb; c=c*c*c; float l=dot(c,vec3(.3,.5,.2));
  c=mix(vec3(l),c,.35)*vec3(.62,.86,1.05)*.34; float g=pow(max(dot(normalize(d*vec3(1.,.35,1.)),uMoonF),0.),6.);
  o=vec4(enc(mix(c,uFog*(1.+3.2*g),exp(-max(d.y,0.)*5.))),1.); }`;
  // light in the haze: the glow of each lamp is exact, a few steps through the shadow maps carve the beams out of it
  const F_HAZE = HEAD + LIGHTS + RAY + `in vec2 vQ; uniform sampler2D uDepth; uniform float uHaze,uNear,uFar,uT; out vec4 o;
float h2(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
void main(){
  float z=textureLod(uDepth,vQ,0.).r*2.-1., d=2.*uNear*uFar/(uFar+uNear-z*(uFar-uNear)); vec3 r=ray(vQ)/1.2; float rl=length(r); r/=rl; float tm=min(d*rl,24.);
  ivec2 q=ivec2(gl_FragCoord.xy)&3; int bi=((q.x^q.y)&1)*8+(q.y&1)*4+(((q.x^q.y)>>1)&1)*2+((q.y>>1)&1); float j=(float(bi)+.5)/16.;
  vec3 acc=vec3(0.);
  for(int i=0;i<6;i++){
    if(i>=uN) break; vec3 c=uCol[i]; if(max(c.r,max(c.g,c.b))<.003) continue; float ln=length(uB[i]-uA[i]), g=0.; vec3 mid=.5*(uA[i]+uB[i]);
    for(int k=0;k<4;k++){ vec3 lp=mix(uA[i],uB[i],(float(k)+.5)/4.); float b=dot(lp-uEye,r), h=sqrt(max(dot(lp-uEye,lp-uEye)-b*b,0.)+.035);
      vec3 e=uEye+r*clamp(b,0.,tm)-lp; float el=length(e)+1e-4; g+=smoothstep(-.12,.55,dot(e/el,uDir[i]))*(atan((tm-b)/h)+atan(b/h))/h; }
    // visibility along the ray, sampled around the closest point (that is where the light is)
    float b=dot(mid-uEye,r), hh=max(length(uEye+r*b-mid),.25), t0=atan(-b/hh), t1=atan((tm-b)/hh), s=0., w=0.;
    for(int k=0;k<4;k++){ float t=b+hh*tan(mix(t0,t1,(float(k)+j)/4.)); vec3 p=uEye+r*t, e=normalize(p-mid); float f=smoothstep(-.12,.55,dot(e,uDir[i]))+.02;
      w+=f; s+=f*shad(i,p,0.)*(1.+.55*sin(p.x*1.7+uT*.21+1.6*sin(p.z*1.3-uT*.13))*sin(p.y*2.1-uT*.17+1.3*sin(p.x*.9+uT*.09))); }
    acc+=c*ln*g*.25*s/w;
  }
  { float b=dot(uFireP-uEye,r), h=sqrt(max(dot(uFireP-uEye,uFireP-uEye)-b*b,0.)+.22); acc+=uFireC*(atan((tm-b)/h)+atan(b/h))/h*.7; }
  o=vec4(acc*uHaze*.0048*mix(.34,1.,smoothstep(1.2,7.5,tm)),1.);      // clear air close by: people keep their shadows
}`;
  const F_DOWN = HEAD + 'in vec2 vQ; uniform sampler2D uS; uniform vec2 uPx; uniform float uFirst; out vec4 o; vec3 g(vec2 d){ vec3 c=textureLod(uS,vQ+d*uPx,0.).rgb; if(uFirst>.5) c=min(dec(c),vec3(12.)); return c; } void main(){ vec3 c=g(vec2(0.))*4.+g(vec2(1.,1.))+g(vec2(-1.,1.))+g(vec2(1.,-1.))+g(vec2(-1.,-1.)); c/=8.; if(uFirst>.5){ float l=max(c.r,max(c.g,c.b)); c*=smoothstep(.45,2.4,l); } o=vec4(c,1.); }';
  const F_UP = HEAD + 'in vec2 vQ; uniform sampler2D uS; uniform vec2 uPx; out vec4 o; vec3 g(vec2 d){ return textureLod(uS,vQ+d*uPx,0.).rgb; } void main(){ vec3 c=(g(vec2(-2.,0.))+g(vec2(2.,0.))+g(vec2(0.,2.))+g(vec2(0.,-2.))+2.*(g(vec2(-1.,1.))+g(vec2(1.,1.))+g(vec2(1.,-1.))+g(vec2(-1.,-1.))))/12.; o=vec4(c,1.); }';
  const F_OUT = HEAD + `in vec2 vQ; uniform sampler2D uS,uHz,uBl; uniform vec2 uHp,uRes; uniform float uExp,uT; out vec4 o;
uniform vec2 uSrc;
vec3 cubic(vec2 q){                                                // sharp, smooth enlargement (Catmull-Rom) when the picture is rendered smaller than the screen
  vec2 p=q*uSrc, c=floor(p-.5)+.5, f=p-c, a=f*(-.5+f*(1.-.5*f)), b=1.+f*f*(-2.5+1.5*f), d=f*(.5+f*(2.-1.5*f)), e=f*f*(-.5+.5*f), m=b+d; vec2 t0=(c-1.)/uSrc, t1=(c+d/m)/uSrc, t2=(c+2.)/uSrc;
  vec3 s=texture(uS,vec2(t1.x,t0.y)).rgb*m.x*a.y+texture(uS,vec2(t0.x,t1.y)).rgb*a.x*m.y+texture(uS,t1).rgb*m.x*m.y+texture(uS,vec2(t2.x,t1.y)).rgb*e.x*m.y+texture(uS,vec2(t1.x,t2.y)).rgb*m.x*e.y;
  return max(s/(m.x*a.y+a.x*m.y+m.x*m.y+e.x*m.y+m.x*e.y),0.); }
float hs(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
void main(){
  vec3 c=dec(min(uSrc.x<uRes.x-1.?cubic(vQ):texture(uS,vQ).rgb,.93)), h=texture(uHz,vQ).rgb;
  c+=h+texture(uBl,vQ).rgb*.085; c*=uExp; c=max(c-.0035,0.);
  float l=max(c.r,max(c.g,c.b)); { float k=l*(1.+l/26.)/(1.+l*.86); vec3 a=c*(k/max(l,1e-4)); a=mix(a,vec3(k),smoothstep(.9,9.,l)*.42); c=mix(1.-exp(-c),min(a,1.),.72); }
  c=pow(c,vec3(.4545)); c=mix(c,c*c*(3.-2.*c),.55); { float g=dot(c,vec3(.3,.59,.11)); c=max(mix(vec3(g),c,1.10),0.); } vec2 u=vQ-.5; u.x*=uRes.x/uRes.y*.75; c*=1.-.42*dot(u,u);
  float k=floor(uT*24.); vec2 z=gl_FragCoord.xy+vec2(k*17.,k*31.); c+=(hs(z)+hs(z+91.7)-1.)*(1.6+2.2*(1.-dot(c,vec3(.33))))/255.; o=vec4(c,1.);     // fine grain: no bands in dark fades
}`;
  const F_MASK = HEAD + `in vec2 vQ; uniform vec4 uRoom; out vec4 o;
float h2(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float ns(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+1.),f.x),f.y); }
void main(){ vec2 x=(vQ-.5)*28.+vec2(0.,2.6); float e=length((x-uRoom.xy)/uRoom.zw), n1=ns(x*.55)*.6+ns(x*1.7)*.3+ns(x*5.)*.1;
  o=vec4(smoothstep(.95,.35,length((x-vec2(0.,3.4))/vec2(5.2,5.4))+(n1-.5)*.9),smoothstep(.85,1.12,e+(n1-.5)*.35),ns(x*.42+3.1)*.62+ns(x*1.15+7.)*.28+ns(x*3.7)*.10+.30*smoothstep(1.,.25,length((x-vec2(-.55,6.25))/vec2(1.35,.95))+(n1-.5)*.9)+.28*smoothstep(1.,.25,length((x-vec2(2.75,5.55))/vec2(1.05,.8))+(n1-.5)*.9)+.26*smoothstep(1.,.25,length((x-vec2(-2.75,5.35))/vec2(.9,.75))+(n1-.5)*.9),1.); }`;
  const V_FIRE = HEAD + 'uniform mat4 uVP; uniform vec3 uFireP,uEye; out vec2 vQ; void main(){ vec2 q=vec2(gl_VertexID&1,(gl_VertexID>>1)&1); vQ=q; vec3 d=uFireP-uEye; vec2 s=normalize(vec2(-d.z,d.x)); gl_Position=uVP*vec4(uFireP+vec3(s.x*(q.x-.5)*.62,q.y*.95-.33,s.y*(q.x-.5)*.62),1.); }';
  const F_FIRE = HEAD + `in vec2 vQ; uniform float uT; uniform vec3 uFireC; out vec4 o; float h2(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float ns(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+1.),f.x),f.y); }
void main(){ vec2 u=vec2((vQ.x-.5)*2.,vQ.y); float n=ns(vec2(u.x*2.6,u.y*3.2-uT*2.6))*.6+ns(vec2(u.x*6.,u.y*6.5-uT*4.6)+9.)*.4; u.x+=(n-.5)*.75*u.y;
  float w=.74*(1.-u.y)*smoothstep(-.05,.22,u.y)+.02, a=smoothstep(w,w*.25,abs(u.x))*smoothstep(1.,.35,u.y+n*.55)*smoothstep(.0,.12,vQ.y); vec3 c=mix(vec3(1.,.16,.015),vec3(1.,.62,.18),smoothstep(.25,.95,a))*a*a; o=vec4(c*.5,1.); }`;
  const F_BOX = HEAD + 'in vec2 vQ; uniform sampler2D uS; uniform vec2 uPx; out vec4 o; void main(){ vec3 c=vec3(0.); for(int a=0;a<2;a++) for(int b=0;b<2;b++) c+=textureLod(uS,vQ+uPx*(vec2(float(a),float(b))*2.-.5),0.).rgb; o=vec4(c*.25,1.); }';
  const F_BLOB = HEAD + 'in vec2 vQ; in float vK; out vec4 o; void main(){ float d=length(vQ); float a=1.-vK*smoothstep(1.,.0,d); o=vec4(vec3(a),1.); }';
  const V_BLOB = HEAD + 'layout(location=6) in vec4 i0; layout(location=7) in vec4 i1; uniform mat4 uVP; uniform vec3 uEye; uniform float uFogD; out vec2 vQ; out float vK; void main(){ vec2 q=vec2(gl_VertexID&1,(gl_VertexID>>1)&1)*2.-1.; vQ=q; vK=i0.w*.85*exp(-length(vec3(i0.x,0.,i0.y)-uEye)*uFogD*1.6); gl_Position=uVP*vec4(i0.x+q.x*i0.z,i1.x+.012,i0.y+q.y*i0.z,1.); gl_Position.z-=.0015*gl_Position.w; }';

  const compiling = [];
  function program(v, f) {                                       // compiled in the background (KHR_parallel_shader_compile), checked at the end
    const p = gl.createProgram(), s = [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]].map(([t, x]) => { const q = gl.createShader(t); gl.shaderSource(q, x); gl.compileShader(q); gl.attachShader(p, q); return q; });
    gl.linkProgram(p); const o = { p, u: {} }; compiling.push(() => {
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Shader: ' + (gl.getProgramInfoLog(p) || '') + s.map(q => gl.getShaderInfoLog(q) || '').join('\n'));
      const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i), k = a.name.replace('[0]', ''); o.u[k] = gl.getUniformLocation(p, a.name); }
    }); return o;
  }
  const par = gl.getExtension('KHR_parallel_shader_compile');
  const P = { str: program(V_STR, F_STR), hero: program(V_MAN(0).replace('void bone', HSHAPE + 'void bone').replace('#version 300 es', '#version 300 es\n#define HERO'), F_HERO), trunkC: program(V_SOLID(1), F_SOLID.replace('void main', '#define CUT\nvoid main')), hair: program(V_MAN(0), F_MAN.replace('void main', '#define HAIR\nvoid main')), solid: program(V_SOLID(0), F_SOLID), trunk: program(V_SOLID(1), F_SOLID), ground: program(V_GROUND, F_GROUND), leaf: program(V_LEAF(0), F_LEAF), man: program(V_MAN(0), F_MAN.replace('uniform float uA2C,uNear2;', 'uniform float uA2C;\n#define uNear2 0.\n')), manN: program(V_MAN(0), F_MAN.replace('uniform float uA2C,uNear2;', 'uniform float uA2C;\n#define uNear2 1.\n')),
    solidD: program(V_SOLID(0), F_DEPTH), trunkD: program(V_SOLID(1), F_DEPTH), leafD: program(V_LEAF(1), F_LEAFD), manD: program(V_MAN(1), F_DEPTH), sky: program(V_FULL, F_SKY), haze: program(V_FULL, F_HAZE),
    down: program(V_FULL, F_DOWN), up: program(V_FULL, F_UP), out: program(V_FULL, F_OUT), blob: program(V_BLOB, F_BLOB), box: program(V_FULL, F_BOX), fire: program(V_FIRE, F_FIRE), mask: program(V_FULL, F_MASK) };

  // ---------------------------------------------------------------- meshes built here (pos 3, normal 3, uv 2, colour 3 + roughness, layer, glow)
  class Mesh {
    constructor() { this.v = []; this.i = []; this.col = [1, 1, 1, .8]; this.ext = [-1, 0]; }
    get n() { return this.v.length / 14; }
    set(col, rough, layer = -1, glow = 0) { this.col = [...col, rough]; this.ext = [layer, glow]; return this; }
    vert(p, n, u, w) { this.v.push(...p, ...n, u, w, ...this.col, ...this.ext); return this.n - 1; }
    quad(a, b, c, d, n, uv = [0, 0, 1, 1]) { n = n || nrm(crs(sub(b, a), sub(d, a))); const o = this.vert(a, n, uv[0], uv[3]); this.vert(b, n, uv[2], uv[3]); this.vert(c, n, uv[2], uv[1]); this.vert(d, n, uv[0], uv[1]); this.i.push(o, o + 1, o + 2, o, o + 2, o + 3); }
    // box with bevelled edges; ts = texture size in metres (0 = uv 0..1 per face); rot around y
    box(c, h, { bev = .006, ts = 0, rot = 0, tilt = 0 } = {}) {
      const cr = Math.cos(rot), sr = Math.sin(rot), ct = Math.cos(tilt), st = Math.sin(tilt), X = p => { let [x, y, z] = p; [y, z] = [y * ct - z * st, y * st + z * ct]; return [x * cr + z * sr, y, z * cr - x * sr]; }, W = p => add(X(p), c);
      const b = Math.min(bev, ...h.map(v => v * .5));
      for (let a = 0; a < 3; a++) for (const s of [-1, 1]) {
        const u = (a + 1) % 3, w = (a + 2) % 3, P_ = (x, y) => { const p = [0, 0, 0]; p[a] = s * h[a]; p[u] = x * (h[u] - b) * s; p[w] = y * (h[w] - b); return W(p); }, n = [0, 0, 0]; n[a] = s;
        // texture upright on the sides: u runs horizontally, v downwards
        const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]], o = this.n;
        for (const [x, y] of pts) { const l = [0, 0, 0]; l[a] = s * h[a]; l[u] = x * s * h[u]; l[w] = y * h[w]; const hu = a === 0 ? l[2] : l[0], hv = a === 1 ? l[2] : -l[1], su = a === 0 ? h[2] : h[0], sv = a === 1 ? h[2] : h[1]; this.vert(P_(x, y), X(n), ts ? hu / ts : hu / su / 2 + .5, ts ? hv / ts : hv / sv / 2 + .5); }
        this.i.push(o, o + 1, o + 2, o, o + 2, o + 3);
      }
      if (b > 0) for (let a = 0; a < 3; a++) { const u = (a + 1) % 3, w = (a + 2) % 3; for (const s of [-1, 1]) for (const t of [-1, 1]) {      // bevel strips
        const Q = (e, k) => { const p = [0, 0, 0]; p[a] = e * (h[a] - b); p[u] = s * (h[u] - (k ? b : 0)); p[w] = t * (h[w] - (k ? 0 : b)); return W(p); }, n = [0, 0, 0]; n[u] = s * .707; n[w] = t * .707;
        const q = s * t > 0 ? [Q(-1, 0), Q(1, 0), Q(1, 1), Q(-1, 1)] : [Q(1, 0), Q(-1, 0), Q(-1, 1), Q(1, 1)]; this.quad(...q, X(n), [.02, .02, .06, .06]); } }
      return this;
    }
    // tube along points with radii
    tube(pts, rad, sides = 8, { vs = 1, us = 1, caps = false, wob = 0 } = {}) {
      let up = [0, 0, 1], L = 0, prev = -1; const N = pts.length;
      for (let k = 0; k < N; k++) {
        const d = nrm(sub(pts[Math.min(N - 1, k + 1)], pts[Math.max(0, k - 1)])); if (Math.abs(dot(d, up)) > .95) up = [1, 0, 0];
        const s = nrm(crs(up, d)), t = crs(d, s); up = t; if (k) L += len(sub(pts[k], pts[k - 1])); const r = Array.isArray(rad) ? rad[k] : rad, o = this.n;
        for (let j = 0; j <= sides; j++) { const a = j / sides * 6.28318, n = add([s[0] * Math.cos(a), s[1] * Math.cos(a), s[2] * Math.cos(a)], t, Math.sin(a)), rr = r * (1 + wob * Math.sin(a * 3 + k * .7) * .5 + wob * Math.sin(a * 5 + 2) * .5); this.vert(add(pts[k], n, rr), n, j / sides * us, L * vs); }
        if (k) for (let j = 0; j < sides; j++) this.i.push(prev + j, prev + j + 1, o + j + 1, prev + j, o + j + 1, o + j);
        if (caps && (k === 0 || k === N - 1)) { const n = k ? d : d.map(v => -v), c = this.vert(pts[k], n, .5, .5), q = this.n; for (let j = 0; j <= sides; j++) { const a = j / sides * 6.28318; this.vert(add(add(pts[k], s, Math.cos(a) * r), t, Math.sin(a) * r), n, .5, .5); } for (let j = 0; j < sides; j++) k ? this.i.push(c, q + j, q + j + 1) : this.i.push(c, q + j + 1, q + j); }
        prev = o;
      }
      return this;
    }
  }
  class Leaves {                                                  // pos 3, normal 3, uv 2, light amount, sway
    constructor() { this.v = []; this.i = []; }
    get n() { return this.v.length / 10; }
    // strip from b along direction d; side = card width axis; droop bends it down; c = atlas cell [u,v,w,h]
    card(b, d, side, w, h, c, { seg = 1, droop = 0, ao = 1, ao0 = null, sway = 1, nr = null, bend = 0 } = {}) {
      d = nrm(d); side = nrm(side); let p = b, o = this.n;
      for (let k = 0; k <= seg; k++) {
        const t = k / seg, n0 = nrm(crs(side, d)), n = nr ? nrm(add(nr, n0, .25)) : n0, a = ao0 == null ? ao : ao0 + (ao - ao0) * t;
        for (const s of [-1, 1]) this.v.push(...add(add(p, side, s * w / 2), n0, -Math.abs(s) * bend * w), ...n, c[0] + c[2] * (s * .5 + .5), c[1] + c[3] * (1 - t), a, sway * t);
        if (k < seg) this.i.push(o, o + 1, o + 3, o, o + 3, o + 2); o += 2; p = add(p, d, h / seg); d = nrm([d[0], d[1] - droop / seg, d[2]]);
      }
    }
  }
  const CL = [[.002, .002, .496, .49], [.502, .002, .496, .49]], FIR = [.002, .503, .496, .495], TWIG = [.125, .503, .25, .24], FERN = [0, 1].map(i => [(518 + i * 128) / 1024, 518 / 1024, 116 / 1024, 500 / 1024]), GR = [[772 / 1024, 576 / 1024, 248 / 1024, 160 / 1024], [772 / 1024, 812 / 1024, 248 / 1024, 156 / 1024]];
  const BARK = [13, 14];
  const soft = (p, rad) => { const P = [], Q = [], n = p.length; for (let k = 0; k < n - 1; k++) for (const t of [0, .5]) { const a = p[Math.max(0, k - 1)], b = p[k], c = p[k + 1], d = p[Math.min(n - 1, k + 2)]; P.push(t ? [0, 1, 2].map(i => (-a[i] + 9 * b[i] + 9 * c[i] - d[i]) / 16) : b); Q.push(t ? (rad[k] + rad[k + 1]) / 2 : rad[k]); } P.push(p[n - 1]); Q.push(rad[n - 1]); return [P, Q]; };
  function broadleaf(H, crown, spread, far) {
    const T = new Mesh(), L = new Leaves(), top = [], rad = []; T.set([.8, .78, .74], 1, BARK[0]); let x = 0, z = 0, vx = 0, vz = 0;
    for (let k = 0; k <= 12; k++) { const y = H * k / 12; if (y > 3.4) { vx = vx * .6 + R(-.07, .07); vz = vz * .6 + R(-.07, .07); x += vx; z += vz; } top.push([x, y - (k ? 0 : .3), z]); rad.push(k === 0 ? .27 : .165 * (1 - .78 * k / 12)); }
    top.splice(1, 0, [0, .22, 0]); rad.splice(1, 0, .19); T.tube(top, rad, 12, { vs: .7, us: 1, wob: .1 });
    const cen = [x, crown + (H - crown) * .62, z], tip = (p, d, s) => { if (far && rnd() < .55) return; if (far) s *= 1.45; for (let q = 0; q < (far ? 1 : 2); q++) { const dd = nrm(add(d, [R(-.6, .6), R(-.25, .6), R(-.6, .6)])), sd = crs(dd, nrm([R(-1, 1), R(-1, 1), R(-1, 1)])); const o = nrm(sub(p, cen)), rr = Math.min(1, len(sub(p, cen)) / (spread * 1.05)); L.card(add(p, dd, -.25), dd, sd, s, s, CL[rnd() * 2 | 0], { ao: .3 + .7 * rr, nr: nrm(add(o, [0, .35, 0])), sway: 1, ao0: .2 + .55 * rr }); } };
    const nB = 11; for (let k = 0; k < nB; k++) {
      const t = k / (nB - 1), y = crown + (H - crown) * t * .85, a = k * 2.4 + R(-.3, .3), l = spread * (1 - .62 * t) * R(.85, 1.12), i = Math.min(12, y / H * 12 + 1 | 0), d = nrm([Math.cos(a), .45 + t * .8, Math.sin(a)]);
      let p = [top[i][0], y, top[i][2]], dd = d; const root = nrm(add(d, [0, 1, 0], .9)), pts = [add(p, root, -.12)], rs = [rad[i] * .8]; p = add(p, root, .14); pts.push(p); rs.push(rad[i] * .55); for (let q = 1; q <= 4; q++) { dd = nrm(add(dd, [R(-.22, .22), R(-.12, .16), R(-.22, .22)])); p = add(p, dd, l / 4); pts.push(p); rs.push(rad[i] * .55 * (1 - q * .21)); if (q > 1) for (let s = 0; s < 3; s++) { const sd = nrm(add(dd, [R(-1, 1), R(-.5, .8), R(-1, 1)])), e = add(p, sd, R(.35, .8)); T.tube([p, e], [rs[q] * .6, .006], 4, { vs: .7 }); tip(e, sd, R(.95, 1.35)); } }
      T.tube(...(far ? [pts, rs] : soft(pts, rs)), 7, { vs: .7 }); tip(p, dd, 1.3);
    }
    tip([x, H, z], [0, 1, 0], 1.4); tip([x, H - .5, z], [.3, 1, .2], 1.4); return { T, L };
  }
  function fir(H, low, far, { wide = 1, dens = 1, dead = 1 } = {}) {
    const T = new Mesh(), L = new Leaves(), bx = .24 * Math.sin(H * 7), bz = .24 * Math.cos(H * 5), at_ = y => { const t = y / H; return [bx * Math.sin(t * 2.6) + bz * t * t, y, bz * Math.sin(t * 2.2) - bx * t * t * .8]; }; T.set([.75, .72, .7], 1, BARK[1]);
    { const pts = [], rad = [], N = far ? 7 : 11; for (let k = 0; k <= N; k++) { const t = k / N; pts.push(k ? at_(H * t) : [0, -.3, 0]); rad.push(k ? (.165 * (1 - t) + .012) * (H / 10) : .27); } pts.splice(1, 0, [0, .2, 0]); rad.splice(1, 0, .19 * H / 10); T.tube(pts, rad, far ? 6 : 10, { vs: .6, wob: .07 }); }
    const gapA = R(0, 6.28), gapW = R(.5, 1), N = Math.round((far ? 54 : 88) * dens * (H - low) / 8.5); let a = R(0, 6.28);
    for (let k = 0; k < N; k++) {
      const t = Math.pow((k + R(-.8, .8) + .8) / (N + .8), .86), y = low + (H - low - .12) * Math.min(.995, Math.max(0, t)); a += 2.4 + R(-.7, .7); const side = Math.abs(((a - gapA) % 6.283 + 9.425) % 6.283 - 3.1416); if (side < gapW && t < .6 && rnd() < .6) continue;           // one side is always thinner
      const full = (2.0 * Math.pow(1 - t, .72) + .26) * wide * (t < .14 ? .55 + 3 * t : 1), l = full * (rnd() < .16 ? R(.45, .7) : R(.78, 1.18)), up_ = -.34 + 1.05 * t * t + R(-.16, .16), d = nrm([Math.cos(a), up_, Math.sin(a)]), sd = nrm(crs([0, 1, 0], d)), b0 = at_(y), dr = (.5 * (1 - t) + .12) * R(.4, 1.3);
      if (!far && t < .8) T.tube([b0, add(add(b0, d, l * .38), [0, -.02 * l, 0]), add(add(b0, d, l * .72), [0, -.11 * l * (1 + dr), 0])], [.02 * (1.1 - t), .012 * (1.1 - t), .004], 4, { vs: .7 });
      const roll = R(-.35, .35), W = l * R(.5, .72), o = { seg: far ? 1 : 3, droop: dr, ao0: .16, ao: 1, nr: nrm(add(d, [0, .75, 0])), sway: .8, bend: .16 };
      for (const q of far ? [roll] : [roll + .55, roll - .6]) L.card(b0, d, add([sd[0] * Math.cos(q), sd[1] * Math.cos(q), sd[2] * Math.cos(q)], [0, 1, 0], Math.sin(q)), W * (far ? 1.45 : 1), l, FIR, o);            // two halves like a roof, never flat
      if (l > .7 && !far) for (let q = 0; q < 2; q++) { const e = R(.35, .85), p0 = add(add(b0, d, l * e), [0, -dr * l * e * e * .55, 0]), dd = nrm(add(add(d, sd, (q ? -1 : 1) * R(.5, 1.1)), [0, R(-1.15, -.35), 0])), h = l * R(.3, .5); L.card(p0, dd, nrm(crs(dd, [R(-.4, .4), 1, R(-.4, .4)])), h * .62, h, TWIG, { seg: far ? 1 : 2, droop: .35, ao0: .45, ao: .9, nr: nrm(add(d, [0, .5, 0])), sway: 1, bend: .1 }); }       // twigs that hang down
    }
    for (let q = 0; q < 3; q++) L.card(at_(H - .55), [R(-.05, .05), 1, R(-.05, .05)], [Math.cos(q * 1.05), 0, Math.sin(q * 1.05)], .34, .8, FIR, { sway: .6 });
    if (!far) for (let k = 0; k < 15 * dead; k++) { const y = R(.9, low + .8), b0 = at_(y), q = R(0, 6.28), l = R(.25, 1.15), d = nrm([Math.cos(q), R(-.5, .15), Math.sin(q)]), m = add(b0, d, l * .55), e = add(m, nrm(add(d, [R(-.5, .5), R(-.45, .3), R(-.5, .5)])), l * .5); T.set([.42, .40, .38], 1, BARK[1]).tube([b0, m, e], [.013, .008, .002], 4, { vs: .7 }); if (l > .6) T.tube([m, add(m, nrm(add(d, [R(-1, 1), R(-.6, .2), R(-1, 1)])), l * .3)], [.006, .002], 3, { vs: .7 }); }
    return { T, L };
  }
  const shrub = (() => { const L = new Leaves(); for (let k = 0; k < 11; k++) { const a = k * 2.4, r = R(0, .35), d = nrm([Math.cos(a) * .8, R(.5, 1.3), Math.sin(a) * .8]); L.card([Math.cos(a) * r, -.08, Math.sin(a) * r], d, crs(d, nrm([R(-1, 1), .4, R(-1, 1)])), R(.8, 1.15), R(.8, 1.2), CL[k & 1], { ao0: .25, ao: 1, nr: nrm(add(d, [0, .4, 0])), sway: .6 }); } return { L }; })();
  const fern = (() => { const L = new Leaves(); for (let k = 0; k < 10; k++) { const a = k / 10 * 6.283 + R(-.2, .2), d = [Math.cos(a), R(.9, 1.7), Math.sin(a)]; L.card([0, -.03, 0], d, crs([0, 1, 0], d), .2, R(.6, .85), FERN[k & 1], { seg: 4, droop: 1.5, ao0: .3, ao: 1, nr: [d[0] * .4, 1, d[2] * .4], sway: .5 }); } return { L }; })();
  const grass = (() => { const L = new Leaves(); for (let k = 0; k < 3; k++) { const a = k * 1.05; L.card([0, -.015, 0], [R(-.2, .2), 1, R(-.2, .2)], [Math.cos(a), 0, Math.sin(a)], 1, .72, GR[k & 1], { ao0: .35, ao: 1, nr: [0, 1, 0], sway: .5 }); } return { L }; })();

  // ---------------------------------------------------------------- GPU buffers
  const vb = d => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW); return b; };
  const at = (l, n, t, norm, st, o, div) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, t, norm, st, o); if (div) gl.vertexAttribDivisor(l, div); };
  function instAttr(floats) { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, floats * 4 * 4096, gl.DYNAMIC_DRAW); for (let k = 0; k < floats / 4; k++) at(6 + k, 4, gl.FLOAT, false, floats * 4, k * 16, 1); return b; }
  function up(m, kind, inst) {
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao); const buf = vb(new Float32Array(m.v));
    if (kind === 'solid') { at(0, 3, gl.FLOAT, false, 56, 0); at(1, 3, gl.FLOAT, false, 56, 12); at(2, 2, gl.FLOAT, false, 56, 24); at(3, 4, gl.FLOAT, false, 56, 32); at(4, 2, gl.FLOAT, false, 56, 48); }
    else { at(0, 3, gl.FLOAT, false, 40, 0); at(1, 3, gl.FLOAT, false, 40, 12); at(2, 2, gl.FLOAT, false, 40, 24); at(3, 2, gl.FLOAT, false, 40, 32); }
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(m.i), gl.STATIC_DRAW);
    const g = { vao, buf, ib, n: m.i.length, inst: inst ? instAttr(8) : null }; gl.bindVertexArray(null); return g;
  }
  const kinds = {};
  { const mk = far => { seed = 77; return [broadleaf(7.6, 4.1, 2.1, far), broadleaf(9.4, 4.6, 2.5, far), broadleaf(8.4, 3.9, 2.3, far), fir(9.4, .55, far, { wide: 1.05 }), fir(12.5, 4.6, far, { wide: .95, dens: .8, dead: 1.6 }), fir(10.6, 2.7, far, { wide: .8, dens: .75, dead: 1.3 }), fir(4.6, .12, far, { wide: .62, dens: 1.5, dead: 0 })]; }, a = mk(false), z = mk(true); a.forEach((t, k) => { kinds['T' + k] = { t: up(t.T, 'solid', true), l: up(t.L, 'leaf', true), lf: up(z[k].L, 'leaf', true), r: k < 3 ? 4.6 : 5.4, cy: k < 3 ? 4.6 : 5, list: [] }; });
    kinds.shrub = { l: up(shrub.L, 'leaf', true), r: 1.3, cy: .5, list: [] }; kinds.fern = { l: up(fern.L, 'leaf', true), r: .9, cy: .3, list: [] }; kinds.grass = { l: up(grass.L, 'leaf', true), r: .6, cy: .2, list: [] }; }

  // ---------------------------------------------------------------- where everything stands
  // the four trees that carry the steel cables, then the forest: thick at the edge, further and further into the fog
  const FIRE = [-5.35, 4.9], BAR = [-5.15, .75];
  const blobs = [];                                               // soft contact shadows [x, z, radius, strength]
  const tree = (k, x, z, s, rot = R(0, 6.3)) => { kinds['T' + k].list.push([x, ground(x, z), z, s, rot, R(.75, 1.15), R(.9, 1.1), 0]); if (roomE(x, z) < 1.3) blobs.push([x, z, .75 * s, .75]); };
  tree(0, -3.72, -.35, 1.02, .4); tree(2, 3.72, -.35, 1.05, 2.2); tree(1, 0, -2.82, 1.02, 4); tree(0, .14, 7.86, 1, 5.3);
  { const pts = [[-3.72, -.35, 1], [3.72, -.35, 1], [0, -2.82, 1], [.14, 7.86, 1]]; let tries = 0, n = 0; const gap = Math.atan2(-.62 * SCENE_ROOM.rx, -.62 * SCENE_ROOM.rz), dens = (x, z) => .5 + .5 * Math.sin(x * .52 + 1.7 * Math.sin(z * .31)) * Math.sin(z * .47 + 1.3 * Math.sin(x * .27 + 2));
    while (n < 235 && tries++ < 14000) {
      const a = R(0, 6.283), e = 1.07 + Math.pow(rnd(), .8) * 2, x = SCENE_ROOM.c[0] + Math.cos(a) * e * SCENE_ROOM.rx, z = SCENE_ROOM.c[1] + Math.sin(a) * e * SCENE_ROOM.rz, g = Math.abs(((Math.atan2(x, z - 2.6) - gap + 9.4248) % 6.2832) - 3.1416), D = dens(x, z);
      if (g < .2 + .1 * e || g < .75 && rnd() < .5 || rnd() > .25 + D) continue; const u = rnd(), young = u < .2 + .12 * D, fr = rnd() < (D > .45 ? .74 : .42), k = young ? 6 : fr ? (rnd() < .3 ? 3 : rnd() < .55 ? 4 : 5) : rnd() * 3 | 0, s = young ? R(.35, 1.05) : k > 2 ? R(.72, 1.28) : R(.9, 1.45), sp = young ? R(.7, 1.3) : R(1.25, 2.6);
      if (pts.some(p => (p[0] - x) ** 2 + (p[1] - z) ** 2 < Math.max(sp, p[2] * .75) ** 2)) continue; pts.push([x, z, sp]); n++; tree(k, x, z, s);
    } }
  { const g = Math.atan2(-.62, -.62); for (let k = 0; k < 40; k++) { const a = g + R(-.62, .62), d = R(21, 34); tree(3 + (rnd() * 3 | 0), Math.sin(a) * d, 2.6 + Math.cos(a) * d, R(.4, .95)); } }
  for (let k = 0; k < 520; k++) { const a = R(0, 6.283), e = 1.03 + Math.pow(rnd(), 1.6) * .9, x = SCENE_ROOM.c[0] + Math.cos(a) * e * SCENE_ROOM.rx, z = SCENE_ROOM.c[1] + Math.sin(a) * e * SCENE_ROOM.rz; if (Math.sin(x * .9 + 2 * Math.sin(z * .6)) * Math.sin(z * .8 + 1) < R(-.7, .25)) continue; kinds.shrub.list.push([x, ground(x, z), z, R(.6, 1.5) * (e < 1.12 ? .7 : 1), R(0, 6.3), R(.6, 1), R(.9, 1.1), 0]); }
  for (let k = 0; k < 760; k++) { const a = R(0, 6.283), e = .93 + Math.pow(rnd(), 1.5) * .7, x = SCENE_ROOM.c[0] + Math.cos(a) * e * SCENE_ROOM.rx, z = SCENE_ROOM.c[1] + Math.sin(a) * e * SCENE_ROOM.rz; if (Math.sin(x * 1.1 + 1.5 * Math.sin(z * .7 + 2)) * Math.cos(z * .9) < R(-.5, .3)) continue; kinds.fern.list.push([x, ground(x, z), z, R(.6, 1.25), R(0, 6.3), R(.7, 1.1), R(.95, 1.1), 0]); }
  for (let k = 0; k < 5200 && kinds.grass.list.length < 4000; k++) { const a = R(0, 6.283), e = Math.sqrt(rnd()) * 1.22, x = SCENE_ROOM.c[0] + Math.cos(a) * e * SCENE_ROOM.rx, z = SCENE_ROOM.c[1] + Math.sin(a) * e * SCENE_ROOM.rz, d = Math.hypot(x / 5, (z - 3.3) / 5.2); if (d < 1 && rnd() > .05 + d * d * .4 || Math.abs(x) < 1.3 && z > -1.6 && z < .5) continue; kinds.grass.list.push([x, ground(x, z), z, R(.16, .42) * (d < 1 ? .6 : 1), R(0, 6.3), R(.7, 1.15), R(.9, 1.1), 0]); }
  for (const p of [[-3.7, -.35], [3.7, -.35], [0, -2.8], [.14, 7.86]]) for (let k = 0; k < 9; k++) { const a = R(0, 6.283), r = R(.25, .6); (k < 3 ? kinds.fern : kinds.grass).list.push([p[0] + Math.cos(a) * r, 0, p[1] + Math.sin(a) * r, k < 3 ? R(.4, .7) : R(.3, .5), R(0, 6.3), .9, 1, 0]); }

  const st = new Mesh();                                          // everything that never moves
  function cable(a, b, sag) { const pts = []; for (let k = 0; k <= 6; k++) { const t = k / 6, p = mix(a, b, t); p[1] -= sag * 4 * t * (1 - t); pts.push(p); } st.tube(pts, .007, 6); }
  st.set([.32, .33, .35], .38); cable([-3.58, 3.15, -.35], [3.58, 3.15, -.35], .25); cable([0, 3.2, -2.65], [0, 3.15, 7.65], .45);
  for (const [x, z, y, s] of [[-3.72, -.35, 3.15, 1.02], [3.72, -.35, 3.15, 1.05], [0, -2.82, 3.2, 1.02], [.14, 7.86, 3.15, 1]]) for (let q = 0; q < 3; q++) { const pts = []; for (let k = 0; k <= 16; k++) { const a = k / 16 * 6.283; pts.push([x + Math.cos(a) * .152 * s, y + (q - 1) * .018, z + Math.sin(a) * .152 * s]); } st.tube(pts, .008, 5); }     // rope slings around the trunks
  const M = { planks: 9, rust: 10, ply: 11, dark: 12 };
  // ---------------------------------------------------------------- everything that has lettering: DJ software, player displays, front plates, keyboard. Drawn once, the waveforms run in the shader
  const UI = { S: 2048, lap: [0, 0, 1536, 945], play: [0, 960, 1024, 502], face: [1536, 0, 512, 720], mix: [1536, 730, 512, 642], keys: [1024, 1400, 640, 446], strip: [0, 1480, 512, 128], top: [0, 1622, 220, 414], sub: [232, 1622, 320, 414] };
  const uvOf = (r, i = 1) => [(r[0] + i) / UI.S, (r[1] + i) / UI.S, (r[0] + r[2] - i) / UI.S, (r[1] + r[3] - i) / UI.S];
  function drawUI() {
    const cv = document.createElement('canvas'); cv.width = cv.height = UI.S; const g = cv.getContext('2d'), F_ = '-apple-system, "Helvetica Neue", Arial, sans-serif';
    { const [X, Y, W, H] = UI.strip; const q = g.createLinearGradient(0, Y, 0, Y + H); q.addColorStop(0, '#d8cfae'); q.addColorStop(1, '#bfb48c'); g.fillStyle = q; g.fillRect(X, Y, W, H); g.fillStyle = '#1d3b26'; g.fillRect(X, Y + 8, W, 5); g.fillRect(X, Y + H - 13, W, 5); g.textAlign = 'center'; g.textBaseline = 'middle'; for (const x of [128, 384]) { g.font = `800 38px ${F_}`; g.fillText('WALDHELL', X + x, Y + 56); g.font = `500 14px ${F_}`; g.fillText('NATURTRÜB  ·  0,33 l', X + x, Y + 90); for (const [d, h] of [[-15, 16], [0, 24], [15, 18]]) { g.beginPath(); g.moveTo(X + x + d - 8, Y + 37); g.lineTo(X + x + d, Y + 37 - h * .9); g.lineTo(X + x + d + 8, Y + 37); g.fill(); } } }
    const box = (x, y, w, h, c, r = 0) => { g.fillStyle = c; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); }, line = (x, y, w, h, c, r = 0) => { g.strokeStyle = c; g.lineWidth = 1.5; g.beginPath(); g.roundRect(x, y, w, h, r); g.stroke(); }, tx = (s, x, y, px, c = '#c9ced6', a = 'left', w = 500) => { g.font = `${w} ${px}px ${F_}`; g.textAlign = a; g.textBaseline = 'middle'; g.fillStyle = c; g.fillText(s, x, y); };
    const HC = ['#e8463c', '#f2922c', '#f0d43a', '#46c95a', '#35b7e8', '#4a6cf0', '#a45cf0', '#e85cb4'], cover = (x, y, s, h) => { const q = g.createLinearGradient(x, y, x + s, y + s); q.addColorStop(0, `hsl(${h} 70% 46%)`); q.addColorStop(1, `hsl(${h + 70} 75% 16%)`); g.fillStyle = q; g.fillRect(x, y, s, s); g.strokeStyle = 'rgba(255,255,255,.5)'; g.lineWidth = s * .03; g.beginPath(); g.arc(x + s * .5, y + s * .5, s * (.18 + .15 * ((h * .37) % 1)), 0, 7); g.stroke(); };
    const over = (x, y, w, h, seed, pos) => { for (let k = 0; k < w; k += 2) { const t = k / w, sec = [.35, .8, .95, .3, .55, 1, .92, .4][Math.min(7, t * 8 | 0)], a = sec * (.55 + .45 * Math.abs(Math.sin(k * 12.9 + seed) * 43758 % 1)) * h; g.fillStyle = t < pos ? '#33507a' : '#4b8ff0'; g.fillRect(x + k, y + h - a, 1.6, a); g.fillStyle = t < pos ? '#7a6a50' : '#f0b060'; g.fillRect(x + k, y + h - a * .5, 1.6, a * .5); } g.fillStyle = '#fff'; g.fillRect(x + w * pos - 1, y - 3, 3, h + 6); };
    const T1 = [['Nachtbus 42', 'Marla Kiesel'], ['Unter Tage', 'Vektor & Lina']], rows = [['Lichtung', 'Tannhain', '132.0', '8A', '6:42'], ['Kein Netz', 'Oda Brandt', '134.0', '9A', '7:05'], ['Warm Rain', 'Low Meadow', '133.0', '8B', '5:58'], ['Unter Tage', 'Vektor & Lina', '135.0', '9A', '6:31'], ['Moos', 'Jonte', '130.0', '7A', '8:12'], ['Glow Worm', 'Hazel Motor', '136.0', '10A', '6:04'], ['Schwarzlicht', 'K. Ahorn', '138.0', '4A', '5:47'], ['Third Generator', 'Pine State', '134.5', '9B', '7:20'], ['Morgentau', 'Marla Kiesel', '128.0', '6A', '9:01'], ['Funkloch', 'Rotkehl', '137.0', '11A', '6:15'], ['Bassgrube', 'Vektor', '140.0', '5A', '5:33']];
    { const [X, Y, W, H] = UI.lap; g.save(); g.translate(X, Y); box(0, 0, W, H, '#0b0d10');
      box(0, 0, W, 38, '#15181d'); tx('PERFORMANCE', 18, 20, 17, '#e8ebf0', 'left', 700); tx('4 DECK', 190, 20, 14, '#6d7581'); tx('SAMPLER', 272, 20, 14, '#6d7581'); tx('FX', 366, 20, 14, '#6d7581'); tx('MASTER  135.00', W / 2, 20, 17, '#ffb347', 'center', 700); box(W - 250, 9, 60, 20, '#b3281f', 4); tx('REC', W - 220, 20, 13, '#fff', 'center', 700); tx('02:47', W - 20, 20, 17, '#c9ced6', 'right', 600);
      box(0, 40, W, 236, '#050608');                                // the running waveforms are drawn here by the shader
      for (const d of [0, 1]) { const x = d ? W / 2 + 104 : 8, w = W / 2 - 112, y = 286; box(x, y, w, 236, '#12151a', 6); cover(x + 12, y + 12, 74, d ? 285 : 18); tx(T1[d][0], x + 100, y + 27, 23, '#fff', 'left', 650); tx(T1[d][1], x + 100, y + 54, 16, '#8f98a5'); tx(d ? '135.00' : '135.00', x + w - 14, y + 28, 30, '#fff', 'right', 700); tx(d ? '9A   -1.2 %' : '8A   +0.7 %', x + w - 14, y + 56, 15, '#46c95a', 'right', 600); tx(d ? '-04:12.6' : '-01:38.2', x + 100, y + 78, 17, '#ffb347', 'left', 650);
        over(x + 12, y + 98, w - 24, 36, d * 7 + 3, d ? .31 : .72); for (let k = 0; k < 8; k++) { const px = x + 12 + (k % 8) * ((w - 24) / 8), pw = (w - 24) / 8 - 6, on = k < (d ? 5 : 6); box(px, y + 146, pw, 34, on ? HC[(k + d * 3) % 8] : '#20252d', 4); tx('ABCDEFGH'[k], px + 9, y + 163, 14, on ? '#000' : '#525a66', 'left', 700); if (on) tx(['Intro', 'Break', 'Drop', 'Vocal', 'Drop 2', 'Outro'][k] || '', px + pw - 7, y + 163, 11, '#000', 'right', 600); }
        for (const [k, s] of ['1/2', '1', '2', '4', '8', '16', 'SYNC', 'KEY'].entries()) { const px = x + 12 + k * ((w - 24) / 8), pw = (w - 24) / 8 - 6, on = k === 3 && d || k === 6; box(px, y + 190, pw, 32, on ? '#245a8c' : '#1b1f26', 4); tx(s, px + pw / 2, y + 206, 14, on ? '#d9efff' : '#8f98a5', 'center', 600); } }
      { const x = W / 2 - 96; box(x, 286, 192, 236, '#12151a', 6); for (let c = 0; c < 4; c++) { const px = x + 30 + c * 44; tx(String([3, 1, 2, 4][c]), px, 302, 13, '#8f98a5', 'center', 700); for (let k = 0; k < 14; k++) box(px - 6, 500 - k * 13, 12, 9, k < [2, 11, 10, 3][c] ? k > 11 ? '#e8463c' : k > 8 ? '#f0d43a' : '#46c95a' : '#20252d', 1); } }
      box(0, 532, 262, H - 532, '#101318'); tx('SAMMLUNG', 18, 554, 13, '#6d7581', 'left', 700); ['Alle Titel', 'Zuletzt gespielt', 'Wald Open Air', '  Warm-up', '  Peak', '  Sonnenaufgang', 'Vinyl Rips', 'USB  •  STICK 1', 'Verlauf'].forEach((s, k) => { if (k === 4) box(8, 570 + k * 36, 246, 32, '#1f3a56', 5); tx(s, 22, 586 + k * 36, 17, k === 4 ? '#fff' : '#a9b1bd'); });
      box(264, 532, W - 264, 34, '#171b21'); const col = [276, 330, 720, 1010, 1130, 1230, 1340]; ['', 'Titel', 'Interpret', 'BPM', 'Key', 'Zeit', 'Bewertung'].forEach((s, k) => tx(s, col[k], 549, 14, '#6d7581', 'left', 700));
      rows.forEach((r, k) => { const y = 568 + k * 35; box(264, y, W - 264, 34, k === 3 ? '#1f3a56' : k % 2 ? '#0e1115' : '#0b0d10'); cover(col[0], y + 3, 28, k * 47); tx(r[0], col[1], y + 18, 17, '#e8ebf0'); tx(r[1], col[2], y + 18, 17, '#a9b1bd'); tx(r[2], col[3], y + 18, 17, '#c9ced6'); tx(r[3], col[4], y + 18, 17, /[89]A/.test(r[3]) ? '#46c95a' : '#a9b1bd', 'left', 650); tx(r[4], col[5], y + 18, 17, '#a9b1bd'); tx('★★★★★'.slice(0, 2 + k * 3 % 4), col[6], y + 18, 15, '#ffb347'); }); g.restore(); }
    { const [X, Y, W, H] = UI.play; g.save(); g.translate(X, Y); box(0, 0, W, H, '#07080a'); box(0, 0, W, 74, '#14171c'); cover(12, 8, 58, 18); tx('Nachtbus 42', 88, 26, 26, '#fff', 'left', 650); tx('Marla Kiesel', 88, 54, 18, '#8f98a5'); tx('8A', W - 170, 37, 28, '#46c95a', 'right', 700); tx('PLAYER 1', W - 18, 37, 20, '#6d7581', 'right', 700); over(16, 330, W - 32, 54, 3, .72); box(0, 396, W, 106, '#101318'); tx('-01:38.2', 20, 450, 52, '#fff', 'left', 650); tx('+0.7 %', 420, 432, 24, '#a9b1bd', 'left', 600); tx('±6   MT', 420, 466, 20, '#e8463c', 'left', 700); tx('135.0', W - 20, 450, 60, '#ffb347', 'right', 700); g.restore(); }
    { const [X, Y, W, H] = UI.face; g.save(); g.translate(X, Y); box(0, 0, W, H, '#24262a'); const at_ = (dx, dz) => [(.5 - dx / .296) * W, (.5 - dz / .416) * H], t = (s, dx, dz, px = 11, c = '#d5d8dc') => tx(s, ...at_(dx, dz), px, c, 'center', 600); for (let k = 0; k < 8; k++) { const [x, y] = at_(.105 - k * .0265, .083); line(x - 21, y - 15, 42, 30, '#0a0b0c', 4); tx('ABCDEFGH'[k], x, y - 23, 10, '#9aa0a8', 'center', 700); } { const [x, y] = at_(0, -.035); g.fillStyle = '#141518'; g.beginPath(); g.arc(x, y, .118 / .296 * W, 0, 7); g.fill(); g.strokeStyle = '#6a6f77'; g.lineWidth = 2; g.stroke(); }
      for (const [s, z] of [['PLAY / PAUSE', -.178], ['CUE', -.135]]) { const [x, y] = at_(.122, z); g.fillStyle = '#0a0b0c'; g.beginPath(); g.arc(x, y, 32, 0, 7); g.fill(); tx(s, x + 2, y - 40, 9.5, '#d5d8dc', 'center', 700); } for (const [s, z] of [['IN', .030], ['OUT', .006], ['RELOOP', -.018]]) { const [x, y] = at_(.128, z); box(x - 14, y - 9, 28, 18, '#0a0b0c', 4); box(x - 11, y - 6, 22, 12, '#c98a2e', 3); tx(s, x, y - 16, 8.5, '#9aa0a8', 'center', 700); }
      { const [x, y] = at_(-.128, -.09); box(x - 13, y - 135, 26, 270, '#16181b', 4); for (let k = -6; k <= 6; k++) box(x + 15, y + k * 20 - 1, k ? 7 : 13, 2, k ? '#8a9098' : '#46c95a'); tx('TEMPO', x, y - 146, 10, '#d5d8dc', 'center', 700); } t('MASTER', -.095, .058, 9); t('SYNC', -.128, .058, 9); t('VINYL', -.062, .058, 9); g.restore(); }
    { const [X, Y, W, H] = UI.mix; g.save(); g.translate(X, Y); box(0, 0, W, H, '#212327'); const at_ = (dx, dz) => [(.5 - dx / .316) * W, (.5 - dz / .396) * H]; for (let c = 0; c < 4; c++) { const x0 = (c - 1.5) * .056 + .012; if (c) { const [x] = at_(x0 - .028, 0); box(x, 24, 1.5, H - 110, '#3d4147'); } tx(String(4 - c), ...at_(x0, .186), 16, '#fff', 'center', 700); ['TRIM', 'HI', 'MID', 'LOW', 'COLOR'].forEach((s, k) => { const [x, y] = at_(x0, .165 - k * .034); g.strokeStyle = '#7d838b'; g.lineWidth = 1.6; g.beginPath(); g.arc(x, y, 19, 2.3, 7.1); g.stroke(); tx(s, x - 27, y + 17, 8.5, '#c9ced6', 'center', 700); }); const [x, y] = at_(x0, -.075); box(x - 5, y - 70, 10, 140, '#0a0b0c', 3); for (let k = 0; k <= 10; k++) box(x - 20, y - 66 + k * 13, k % 5 ? 7 : 12, 1.6, '#8a9098'); const [cx, cy] = at_(x0, -.008); box(cx - 16, cy - 8, 32, 16, c === 1 ? '#f2922c' : '#3a3226', 3); tx('CUE', cx, cy, 10, c === 1 ? '#000' : '#c98a2e', 'center', 700); }
      { const [x, y] = at_(.012, -.16); box(x - 76, y - 5, 152, 10, '#0a0b0c', 3); tx('A', x + 90, y, 12, '#c9ced6'); tx('B', x - 98, y, 12, '#c9ced6'); } ['MIC', 'MASTER', 'BOOTH', 'PHONES'].forEach((s, k) => tx(s, ...at_(-.135, .15 - k * .055 - .019), 9, '#c9ced6', 'center', 700)); { const [x, y] = at_(.142, .13); box(x - 18, y - 42, 36, 84, '#0a0b0c', 3); tx('ECHO', x, y - 22, 11, '#9fd4ff', 'center', 700); tx('1/2', x, y, 14, '#fff', 'center', 700); tx('135', x, y + 24, 11, '#9fd4ff', 'center', 600); } tx('LEVEL', ...at_(.142, -.006), 9, '#c9ced6', 'center', 700); tx('ON / OFF', ...at_(.142, -.112), 9, '#c9ced6', 'center', 700); g.restore(); }
    for (const [reg, cones] of [[UI.top, [[.5, .68, .40, 1]]], [UI.sub, [[.5, .5, .45, 1]]]]) { const [X, Y, W, H] = reg; g.save(); g.translate(X, Y); g.beginPath(); g.rect(0, 0, W, H); g.clip(); box(0, 0, W, H, '#1b1b1d'); for (const [cx, cy, rr] of cones) { const x = cx * W, y = cy * H, R_ = rr * W, ring = (r, a, b) => { const q = g.createLinearGradient(x, y - r, x, y + r); q.addColorStop(0, a); q.addColorStop(1, b); g.fillStyle = q; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); }; ring(R_, '#4c4c50', '#242426'); ring(R_ * .93, '#0b0b0c', '#303034'); ring(R_ * .82, '#131314', '#46464b'); ring(R_ * .32, '#55555b', '#1b1b1d'); }
      if (reg === UI.top) { const q = g.createLinearGradient(0, 24, 0, 140); q.addColorStop(0, '#0a0a0b'); q.addColorStop(1, '#3f3f44'); g.fillStyle = q; g.beginPath(); g.moveTo(24, 24); g.lineTo(W - 24, 24); g.lineTo(W - 24, 136); g.lineTo(24, 136); g.fill(); box(W / 2 - 17, 58, 34, 44, '#050506', 4); } g.restore(); }
    { const [X, Y, W, H] = UI.keys; g.save(); g.translate(X, Y); box(0, 0, W, H, '#8d9095'); box(42, 24, W - 84, 226, '#1a1b1d', 8); const rw = ['⎋ 1 2 3 4 5 6 7 8 9 10 11 12 ⏻', '^ 1 2 3 4 5 6 7 8 9 0 ß ´ ⌫', '⇥ Q W E R T Z U I O P Ü + ⏎', '⇪ A S D F G H J K L Ö Ä #', '⇧ < Y X C V B N M , . - ⇧', 'fn ⌃ ⌥ ⌘ _ ⌘ ⌥ ◂ ▾ ▸']; let y = 30; rw.forEach((r, i) => { const ks = r.split(' '), h = i ? 35 : 22, tot = W - 96, sp = ks.map((k, j) => k === '_' ? 5 : j === 0 && i > 0 && i < 5 || j === ks.length - 1 && i > 0 && i < 5 ? 1.6 : 1), sum = sp.reduce((a, b) => a + b, 0); let x = 48; ks.forEach((k, j) => { const w = tot * sp[j] / sum; box(x + 1.5, y + 1.5, w - 3, h - 3, '#050506', 4); if (k !== '_') tx(k, x + w / 2, y + h / 2, i ? 13 : 9, '#dfe6f2', 'center', 500); x += w; }); y += h + 1; }); box(W / 2 - 105, 266, 210, 158, '#96999e', 10); line(W / 2 - 105, 266, 210, 158, '#74777c', 10); g.restore(); }
    return cv;
  }
  const DESK = { y: .957, z: -.05 };
  function booth() {
    let cable; const W = 1.12, D = .37, z = DESK.z, y = DESK.y, plate = (x, h, zz, hx, hz, reg) => st.set([1, 1, 1], .4, -5).quad([x + hx, h, zz - hz], [x - hx, h, zz - hz], [x - hx, h, zz + hz], [x + hx, h, zz + hz], [0, 1, 0], uvOf(reg));
    // top of thick boards, front of old planks that nobody cut to the same length
    { let zz = z - D; for (const w of [.13, .11, .14, .12, .105, .135]) { st.set([.8 * R(.85, 1.1), .75 * R(.85, 1.1), .7 * R(.85, 1.1)], .92, M.dark).box([R(-.012, .012), .935 + R(-.002, .002), zz + w / 2], [W + R(.01, .06), .021, w / 2 - .003], { ts: .9, bev: .004, rot: R(-.004, .004) }); zz += w; } }
    { let x = -W; while (x < W - .03) { const w = Math.min(R(.09, .17), W - x), h = R(.40, .445); st.set([.9 * R(.65, 1.1), .85 * R(.65, 1.1), .78 * R(.65, 1.1)], 1, rnd() < .25 ? M.dark : M.planks).box([x + w / 2, .905 - h, z + D - .012 + R(-.005, .005)], [w / 2 - .004, h, .011], { ts: .8, bev: .003, rot: R(-.01, .01) }); x += w; } }
    for (const s of [-1, 1]) for (let k = 0; k < 5; k++) st.set([.85 * R(.7, 1.1), .8 * R(.7, 1.1), .74 * R(.7, 1.1)], 1, M.planks).box([s * W, .82 - k * .168, z + R(-.01, .01)], [.012, .076, D - .02], { ts: .8, bev: .003 });
    st.set([.05, .05, .055], .45); for (const x of [-W + .03, W - .03]) for (const q of [-D + .03, D - .04]) st.box([x, .46, z + q], [.022, .46, .022], { bev: .004 });
    const cyl = (x, h0, zz, r, h, c, ro, n = 14, g) => { st.set(c, ro, -1, g || 0).tube([[x, y + h0, zz], [x, y + h0 + h, zz]], r, n, { caps: true }); }, lamp = (x, h, zz, a, b, c, g = .8) => st.set(c, .4, -1, g).box([x, y + h, zz], [a, .0016, b], { bev: 0 });
    const HOT = [[1, .2, .1], [1, .55, .05], [.2, 1, .3], [.1, .55, 1], [.6, .2, 1], [1, .15, .6], [.1, .9, .9], [1, .85, .2]];
    // two players: big wheel near the DJ, display tilted up at the back
    for (const s of [-1, 1]) {
      const x = s * .345, cz = -.13, B = .055; st.set([.02, .02, .022], .38).box([x, y + B / 2 + .006, cz], [.155, B / 2, .215], { bev: .008 }); st.set([.045, .045, .05], .5).box([x, y + B + .007, cz], [.148, .002, .208], { bev: .001 });
      st.set([.03, .03, .033], .35).box([x, y + B + .034, cz + .155], [.15, .007, .072], { bev: .005, tilt: -.42 });
      { const a = -.42, cy = y + B + .0425, zz = cz + .1525, ux = [0, Math.sin(-a), Math.cos(a)], c0 = [x, cy, zz], q = (dx, h) => add([c0[0] + dx, c0[1], c0[2]], ux, h); st.set([1, 1, 1], .2, -4).quad(q(.108, -.052), q(-.108, -.052), q(-.108, .054), q(.108, .054), nrm([0, Math.cos(a), Math.sin(a)]), uvOf(UI.play)); }
      cyl(x, B + .006, cz - .035, .108, .010, [.03, .03, .032], .3, 36); cyl(x, B + .016, cz - .035, .101, .0065, [.10, .10, .11], .28, 36); cyl(x, B + .0225, cz - .035, .092, .002, [.035, .035, .04], .22, 36); cyl(x, B + .0245, cz - .035, .034, .0012, [.03, .12, .3], .2, 24, .9);
      plate(x, y + B + .0095, cz, .148, .208, UI.face); { const h = y + B + .0262, c = cz - .035; st.set([1, 1, 1], .2, -6).quad([x + .033, h, c - .033], [x - .033, h, c - .033], [x - .033, h, c + .033], [x + .033, h, c + .033], [0, 1, 0]); }
      { const ring = []; for (let k = 0; k <= 40; k++) { const a = k / 40 * 6.283; ring.push([x + Math.cos(a) * .1045, y + B + .0175, cz - .035 + Math.sin(a) * .1045]); } st.set(s < 0 ? [.1, .5, 1] : [1, .35, .1], .4, -1, .9).tube(ring, .0016, 5); }
      cyl(x + .122, B + .006, cz - .178, .015, .006, [.05, .9, .25], .4, 16, .8); cyl(x + .122, B + .006, cz - .135, .015, .006, [1, .5, .05], .4, 16, .8);
      for (let k = 0; k < 8; k++) lamp(x + .105 - k * .0265, B + .0095, cz + .083, .0105, .0065, HOT[(k * 3 + (s > 0 ? 2 : 0)) % 8], .55);
      st.set([.008, .008, .009], .5).box([x - .128, y + B + .008, cz - .09], [.004, .002, .075], { bev: 0 }); st.set([.35, .35, .37], .35).box([x - .128, y + B + .015, cz - .09 + s * .022], [.011, .007, .006], { bev: .002 }); for (let k = 0; k < 3; k++) cyl(x - .128, B + .006, cz + .02 + k * .024, .006, .004, [.1, .1, .11], .4, 8);
    }
    // four channel mixer between them
    { const cz = -.13, B = .062; st.set([.02, .02, .022], .36).box([0, y + B / 2 + .006, cz], [.165, B / 2, .205], { bev: .007 }); st.set([.05, .05, .055], .5).box([0, y + B + .007, cz], [.158, .002, .198], { bev: .001 }); plate(0, y + B + .0095, cz, .158, .198, UI.mix);
      for (let c = 0; c < 4; c++) { const x = (c - 1.5) * .056 + .012; for (let k = 0; k < 5; k++) { const kz = cz + .165 - k * .034; cyl(x, B + .007, kz, .0082, .017, k === 4 ? [.05, .16, .4] : [.022, .022, .024], .45, 12); st.set([.6, .6, .6], .5).box([x + R(-.003, .003), y + B + .0245, kz - .004], [.0009, .0006, .0038], { bev: 0 }); }
        for (let k = 0; k < 9; k++) lamp(x + .019, B + .0095, cz + .055 - k * .0095, .0022, .0032, k > 6 - (c * 5 % 3) ? [.03, .03, .03] : k > 5 ? [1, .15, .05] : k > 3 ? [1, .7, .05] : [.1, 1, .25], k > 6 - (c * 5 % 3) ? 0 : .8);
        st.set([.006, .006, .007], .5).box([x, y + B + .0085, cz - .075], [.0018, .0015, .042], { bev: 0 }); st.set([.45, .45, .47], .35).box([x, y + B + .017, cz - .075 + [.03, .026, -.03, -.012][c]], [.0085, .008, .0055], { bev: .002 }); }
      st.set([.006, .006, .007], .5).box([.012, y + B + .0085, cz - .16], [.045, .0015, .0018], { bev: 0 }); st.set([.45, .45, .47], .35).box([.03, y + B + .017, cz - .16], [.0055, .008, .0085], { bev: .002 });
      for (let k = 0; k < 4; k++) cyl(-.135, B + .007, cz + .15 - k * .055, .0095, .015, [.03, .03, .033], .4, 12); lamp(.142, B + .0095, cz + .13, .010, .024, [.15, .45, 1], .6); cyl(.142, B + .007, cz + .02, .014, .014, [.04, .04, .045], .35, 16); cyl(.142, B + .007, cz - .09, .012, .006, [1, .3, .05], .4, 14, .7); }
    // laptop on a stand, off to one side and turned to the DJ
    { const X = .74, Z = .02, ro = .52, cr = Math.cos(ro), sr = Math.sin(ro), T_ = (a, h, b) => [X + a * cr + b * sr, y + h, Z + b * cr - a * sr], B = (c, h, o) => st.box(T_(...c), h, { rot: ro, ...o }); st.set([.03, .03, .033], .4); for (const s of [-1, 1]) { st.tube([T_(s * .12, .005, -.09), T_(s * .12, .005, .10), T_(s * .12, .21, .06), T_(s * .12, .225, -.10)], .006, 6); } st.tube([T_(-.12, .005, .1), T_(.12, .005, .1)], .006, 6);
      st.set([.30, .30, .32], .32); B([0, .236, -.02], [.165, .0075, .115], { bev: .003 });  st.set([.30, .30, .32], .32); B([0, .345, .128], [.165, .106, .0038], { bev: .003, tilt: .2 });
      const a = .2, q = (dx, h) => T_(dx, .345 + h * Math.cos(a), .1228 + h * Math.sin(a)), n = nrm(sub(T_(0, .2, -1), T_(0, 0, 0))); st.set([1, 1, 1], .2, -3).quad(q(.156, -.096), q(-.156, -.096), q(-.156, .096), q(.156, .096), n, uvOf(UI.lap)); const t = (a, b) => T_(a, .2438, b - .0); st.set([1, 1, 1], .4, -5).quad(t(.164, -.134), t(-.164, -.134), t(-.164, .094), t(.164, .094), [0, 1, 0], uvOf(UI.keys)); st.set([.02, .02, .022], .4).tube([T_(-.13, .2445, .108), T_(.13, .2445, .108)], .006, 8, { caps: true });
      cable = T_; }
    // bottle, cups, cables
    bottle(-.95, y, .12, 1); bottle(.98, y, -.22, 0); cup(-.62, y, .2, 0); cup(1.02, y, .16, 1);
    const wire = (pts, r = .0036, c = [.014, .014, .015]) => { let P_ = pts, q = pts.map(() => r); [P_, q] = soft(P_, q); [P_, q] = soft(P_, q); st.set(c, .55).tube(P_, q, 6); }, plug = (p, d, h = [.006, .0045, .013]) => { st.set([.02, .02, .021], .45).box(p, h, { bev: .002, rot: d }); };
    { const T_ = cable, back = .098;                                // from the laptop: one USB lead to each player, one to the mixer, power supply down the back
      for (const [k, [tx, tz]] of [[.375, back], [-.315, back], [.05, .085]].entries()) { const a = T_(.166, .238, -.06 + k * .022), o = T_(.21, .225, -.06 + k * .022); plug(T_(.172, .238, -.06 + k * .022), .52, [.012, .0035, .0055]); wire([a, o, T_(.24, .06, -.02 + k * .03), [.80 - k * .07, y + .006, .16 + k * .022], [(tx + .75) / 2, y + .005, .235 - k * .02 + R(-.01, .01)], [tx + .03, y + .006, .20 - k * .015], [tx, y + .028, tz + .02], [tx, y + .035, tz]], .0026, k === 1 ? [.35, .35, .36] : undefined); plug([tx, y + .035, tz + .008], 0); }
      const p = T_(-.166, .238, -.07); plug(T_(-.175, .238, -.07), .52, [.014, .0035, .006]); wire([p, T_(-.22, .20, -.05), T_(-.24, .02, .02), [.93, y + .006, .22], [1.02, y + .008, .30], [1.06, y - .06, .345], [1.05, .45, .36], [1.0, .06, .42], [1.02, .035, .60]], .0032, [.42, .42, .43]); st.set([.5, .5, .5], .4).box([1.02, .03, .66], [.038, .016, .038], { bev: .008 }); }
    for (const s_ of [-1, 1]) { const x = s_ * .345; wire([[x - .05, y + .03, .098], [x - .05, y + .012, .15], [x * .72, y + .005, .205 + s_ * .012], [.0 + s_ * .07, y + .008, .17], [s_ * .07, y + .035, .09]], .003, [.35, .03, .03]); wire([[x - .054, y + .03, .098], [x - .056, y + .01, .155], [x * .74, y + .005, .216 + s_ * .012], [.0 + s_ * .078, y + .008, .176], [s_ * .078, y + .035, .09]], .003, [.42, .42, .40]); wire([[x + .08, y + .028, .098], [x + .09, y + .008, .16], [x + .06, y + .006, .26], [x * .7, y - .01, .328], [x * .5 + .1, .5, .335], [.24 + s_ * .03, .07, .40], [.22 + s_ * .05, .045, .46]], .0036); }
    // multi-socket on the ground, extension lead to the generator, speaker leads out of the mixer
    { const c = [.22, .028, .50]; st.set([.62, .62, .60], .5).box(c, [.19, .022, .030], { bev: .006 }); for (let k = 0; k < 6; k++) { const x = c[0] - .15 + k * .056; st.set([.05, .05, .05], .6).tube([[x, .0495, .50], [x, .0508, .50]], .019, 14, { caps: true }); if (k !== 2) { st.set([.02, .02, .021], .5).tube([[x, .05, .50], [x, .083, .50]], [.017, .012], 10, { caps: true }); } } st.set([1, .12, .04], .4, -1, 1.6).box([c[0] + .172, .051, .50], [.007, .003, .012], { bev: .001 });
      wire([[.02, .03, .50], [-.12, .012, .56], [-.3, .010, .40], [-.1, .010, -.1], [.6, .010, -.75], [1.6, .012, -1.5], [2.9, .012, -1.9], [3.6, .014, -2.6], [4.6, .012, -2.75], [5.25, .10, -2.95]], .0058, [.62, .20, .02]); }
    for (const [s_, X, Z] of [[-1, -2.52, -.82], [1, 2.4, -1.08]]) wire([[s_ * .11, y + .03, .078], [s_ * .125, y + .01, .13], [s_ * .16, y + .006, .29], [s_ * .19, y - .02, .335], [s_ * .24, .5, .34], [s_ * .34, .02, .38], [s_ * 1.0, .012, .30 + R(-.1, .1)], [s_ * 1.7, .012, -.3], [X * .93, .012, Z - .35], [X, .25, Z - .28]], .0052);
    blobs.push([-.5, z, 1.0, .75], [.5, z, 1.0, .75]);
  }
  // turned shape: profile [height, radius], axis from p along d; uv area for the label
  function lathe(p, d, prof, n = 22, reg = null, turn = 0) {
    d = nrm(d); const u = nrm(crs(Math.abs(d[1]) > .9 ? [0, 0, 1] : [0, 1, 0], d)), w = crs(d, u), o = st.n, m = prof.length, R_ = reg && uvOf(reg); prof.forEach(([h, r_], k) => { const a = prof[Math.max(0, k - 1)], b = prof[Math.min(m - 1, k + 1)], th = Math.atan2(b[0] - a[0], b[1] - a[1]), nr = Math.sin(th), nd = -Math.cos(th); for (let j = 0; j <= n; j++) { const q = j / n * 6.28318 + turn, e = add([u[0] * Math.cos(q), u[1] * Math.cos(q), u[2] * Math.cos(q)], w, Math.sin(q)); st.vert(add(add(p, d, h), e, r_), nrm(add([e[0] * nr, e[1] * nr, e[2] * nr], d, nd)), R_ ? R_[0] + (R_[2] - R_[0]) * j / n : j / n, R_ ? R_[3] + (R_[1] - R_[3]) * k / (m - 1) : h * 8); } });
    for (let k = 0; k < m - 1; k++) for (let j = 0; j < n; j++) { const q = o + k * (n + 1) + j; st.i.push(q, q + 1, q + n + 2, q, q + n + 2, q + n + 1); }
  }
  function bottle(x, y, z, c, lie) {
    const p = lie == null ? [x, y, z] : [x, y + .031, z], d = lie == null ? [0, 1, 0] : [Math.cos(lie), 0, Math.sin(lie)], tn = (x * 37 + z * 91) % 6.28;
    st.set(c ? [.055, .019, .005] : [.010, .040, .013], .13); lathe(p, d, [[.004, .001], [.001, .026], [.004, .030], [.012, .031], [.118, .031], [.136, .0285], [.152, .021], [.166, .0155], [.182, .0132], [.206, .0126], [.207, .0142], [.213, .0142], [.214, .0128], [.224, .0126], [.226, .0118], [.226, .0095], [.20, .0090]]);
    st.set([1, 1, 1], .62, -5); lathe(p, d, [[.040, .0314], [.100, .0314]], 22, UI.strip, tn); st.set(c ? [.34, .25, .08] : [.30, .30, .31], .35); lathe(p, d, [[.190, .0142], [.196, .0142]], 16);
  }
  function cup(x, y, z, c, lie) {
    const p = lie == null ? [x, y, z] : [x, y + .04, z], d = lie == null ? [0, 1, 0] : [Math.cos(lie), -.1, Math.sin(lie)]; st.set(c ? [.48, .025, .025] : [.50, .50, .49], .38);
    lathe(p, d, [[.004, .001], [.003, .027], [.0, .029], [.004, .0305], [.040, .0335], [.041, .0325], [.044, .0325], [.045, .0345], [.112, .0405], [.114, .0425], [.117, .0425], [.118, .0405], [.114, .0395], [.06, .0350]], 26); if (lie == null) { st.set([.11, .045, .008], .16); lathe(p, d, [[.088, .0375], [.089, .001]], 20); st.set([.55, .5, .4], .9); lathe(p, d, [[.0885, .0376], [.0905, .034]], 20); }
  }
  function clutter() {
    // the fallen trunk by the fire is a bench, a leaning dead tree and branches lie at the edge
    const log = (p, r, n = 14) => { const rad = p.map((_, k) => r * (1 - .10 * k) * R(.95, 1.05)); st.set([.8, .76, .72], 1, BARK[0]).tube(p, rad, n, { vs: .7, wob: .09 }); for (const e of [0, p.length - 1]) { const d = nrm(sub(p[e], p[e ? e - 1 : 1])); st.set([.55, .40, .24], .9).tube([add(p[e], d, -.01), add(p[e], d, .012)], rad[e] * .96, n, { caps: true }); } };
    log([[-6.78, .20, 5.42], [-6.1, .21, 5.98], [-5.45, .19, 6.45], [-4.72, .17, 6.98]], .205); blobs.push([-6.3, 5.8, .75, .8], [-5.3, 6.5, .75, .8]);
    log([[7.6, .1, 8.9], [6.7, 1.6, 9.3], [5.6, 3.5, 9.9], [4.4, 5.6, 10.6]], .15, 9); log([[-7.9, .35, -3.4], [-6.6, .22, -4.2], [-5.0, .2, -4.7]], .19, 10);
    for (let k = 0; k < 26; k++) { const a = R(0, 6.283), e = R(.62, 1.05), x = SCENE_ROOM.c[0] + Math.cos(a) * e * SCENE_ROOM.rx, z = SCENE_ROOM.c[1] + Math.sin(a) * e * SCENE_ROOM.rz, q = R(0, 6.283), l = R(.25, .9), m = [x + Math.cos(q) * l * .5, .02 + ground(x, z), z + Math.sin(q) * l * .5]; st.set([.5, .47, .44], 1, BARK[1]).tube([[x, .015 + ground(x, z), z], m, add(m, [Math.cos(q + .5) * l * .5, R(-.01, .06), Math.sin(q + .5) * l * .5])], [.014, .011, .004], 5, { vs: .7 }); }
    // firewood
    for (let k = 0; k < 13; k++) { const row = k < 6 ? 0 : k < 10 ? 1 : 2, i = k - [0, 6, 10][row], x = -7.05 + (i + row * .5) * .135 + R(-.015, .015), y = .065 + row * .115, z = 4.35 + R(-.05, .05), a = R(-.09, .09), l = R(.17, .23), d = [Math.sin(a) * l, R(-.01, .01), Math.cos(a) * l]; const r = R(.05, .066); st.set([.8, .76, .7], 1, BARK[k & 1]).tube([sub([x, y, z], d), add([x, y, z], d)], r, 9, { vs: .7, wob: .1 }); for (const s of [-1, 1]) st.set([.55, .40, .24], .9).tube([add([x, y, z], d, s * .98), add([x, y, z], d, s * 1.02)], r * .95, 9, { caps: true }); }
    // two pallets, a rolled cable, a rucksack, things people left behind
    const pal = (x, y, z, ro) => { const cr = Math.cos(ro), sr = Math.sin(ro), B = (a, h, b, hh) => { st.set([.8 * R(.7, 1.1), .72 * R(.7, 1.1), .62 * R(.7, 1.1)], 1, M.planks).box([x + a * cr + b * sr, y + h, z + b * cr - a * sr], hh, { ts: .8, bev: .003, rot: ro + R(-.008, .008) }); }; for (let k = 0; k < 7; k++) B(0, .133, -.35 + k * .117, [.6, .010, .045]); for (const a of [-.52, 0, .52]) { B(a, .07, 0, [.05, .05, .39]); B(a, .012, 0, [.05, .010, .4]); } };
    pal(4.28, 0, -1.72, .38); pal(4.33, .145, -1.69, .52); blobs.push([4.3, -1.7, .8, .8]);
    { const c = [3.98, .33, -1.6]; for (let k = 0; k < 4; k++) { const p = [], rr = .155 - k * .012; for (let q = 0; q <= 22; q++) { const a = q / 22 * 6.283; p.push([c[0] + Math.cos(a) * rr * R(.95, 1.05), c[1] - .02 + k * .015, c[2] + Math.sin(a) * rr * R(.95, 1.05)]); } st.set([.018, .018, .02], .6).tube(p, .0085, 6); } }
    bottle(-5.02, 0, 6.05, 1); bottle(-4.88, 0, 6.12, 0, 1.1); bottle(-3.05, .0, 6.7, 1, 4.2); bottle(4.92, .40, .62, 0); cup(5.15, .40, .48, 1); cup(2.95, 0, 6.6, 1, .7); cup(-2.6, 0, 1.25, 0, 3.9); { const on = (X, Z, ro, a) => [X + a * Math.cos(ro), 1.022 + ground(X, Z), Z - a * Math.sin(ro)]; let q = on(-7.05, .95, 1.42, -.32); cup(...q, 1); q = on(-7.05, .95, 1.42, .2); bottle(...q, 0); q = on(6.35, 7.35, .52, .1); bottle(...q, 1); } bottle(1.98, .0, -.6, 0);
    // a string of warm bulbs over the bar, tied to whatever stood there
    const pole = [-6.35, 0, 2.3]; st.set([.6, .57, .52], 1, BARK[1]).tube([[pole[0], -.1, pole[2]], [pole[0] + .05, 1.4, pole[2] - .03], [pole[0] - .02, 2.75, pole[2] + .04]], [.05, .042, .034], 8, { vs: .7 });
    for (const [a, b, sag, n] of [[[-3.84, 2.72, -.30], [-6.37, 2.7, 2.32], .34, 11], [[-6.37, 2.66, 2.34], [-7.9, 2.5, -.6], .28, 7]]) { st.set([.02, .02, .02], .6); const P_ = t => { const p = mix(a, b, t); p[1] -= sag * 4 * t * (1 - t); return p; }, pts = []; for (let k = 0; k <= 12; k++) pts.push(P_(k / 12)); st.tube(pts, .005, 5); for (let k = 0; k < n; k++) { const p = P_((k + .5) / n + R(-.012, .012)); st.set([.02, .02, .02], .5).tube([p, add(p, [0, -.035, 0])], .010, 7); st.set([1, .50, .16], .4, -1, k === 4 ? .05 : 1.7).tube([add(p, [0, -.035, 0]), add(p, [0, -.052, 0]), add(p, [0, -.075, 0]), add(p, [0, -.09, 0])], [.010, .021, .021, .006], 9, { caps: true }); } }
  }
  function speaker(x, z, rot) {
    const k_ = Math.cos(rot), s_ = Math.sin(rot), W_ = c => [x + c[0] * k_ + c[2] * s_, c[1], z + c[2] * k_ - c[0] * s_], B = (c, h, o) => st.box(W_(c), h, { rot, ...o }), T_ = (p, r, n, o) => st.tube(p.map(W_), r, n, o), front = (c, hx, hy, reg) => { st.set([1, 1, 1], .5, -7).quad(W_([c[0] - hx, c[1] - hy, c[2]]), W_([c[0] + hx, c[1] - hy, c[2]]), W_([c[0] + hx, c[1] + hy, c[2]]), W_([c[0] - hx, c[1] + hy, c[2]]), [s_, 0, k_], uvOf(reg)); };
    for (const [y0, hx, hy, hz, reg] of [[.385, .275, .345, .31, UI.sub], [1.29, .195, .345, .18, UI.top]]) {
      st.set([.024, .024, .026], .78); B([0, y0, 0], [hx, hy, hz], { bev: .016 }); st.set([.030, .030, .032], .5); for (const s of [-1, 1]) { B([s * (hx - .017), y0, hz + .004], [.013, hy - .012, .007], { bev: .003 }); B([0, y0 + s * (hy - .017), hz + .004], [hx - .012, .013, .007], { bev: .003 }); }
      front([0, y0, hz + .0045], hx - .028, hy - .028, reg);
      st.set([.11, .11, .115], .35); for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) B([a * (hx - .014), y0 + b * (hy - .014), c * (hz - .014)], [.019, .019, .019], { bev: .008 });      // corner caps
      for (const s of [-1, 1]) { st.set([.010, .010, .011], .9); B([s * (hx - .001), y0 + .06, 0], [.003, .055, .085], { bev: .002 }); st.set([.035, .035, .037], .4); T_([[s * (hx + .004), y0 + .06, -.078], [s * (hx + .022), y0 + .06, -.055], [s * (hx + .022), y0 + .06, .055], [s * (hx + .004), y0 + .06, .078]], .009, 8); }
      for (const [a, c] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) if (hx > .2) { st.set([.015, .015, .015], .9); T_([[a * (hx - .05), .0, c * (hz - .05)], [a * (hx - .05), .045, c * (hz - .05)]], .022, 10, { caps: true }); }
    }
    st.set([.05, .05, .052], .35); T_([[0, .725, 0], [0, .955, 0]], .0175, 14); T_([[0, .725, 0], [0, .745, 0]], .042, 16, { caps: true }); st.set([.1, .35, 1], .4, -1, 1.1); B([.135, .972, .1895], [.005, .0022, .0015], { bev: 0 }); st.set([.015, .015, .016], .55); T_([[.05, .52, -.30], [.05, .52, -.35], [.055, .75, -.36], [.05, 1.1, -.24], [.05, 1.1, -.175]], .006, 6); blobs.push([x, z, .62, .8]);
  }
  { const [x, z] = BAR, y = .945; st.set([.8, .75, .68], .9, M.dark).box([x, y, z], [.42, .02, .42], { ts: .9, bev: .004, rot: .3 });          // boards on a barrel: the bar table
    y; for (const [a, b, c] of [[.18, .1, 0], [-.2, -.16, 1], [-.05, .24, 0], [.02, -.27, 1], [.27, -.05, 1]]) bottle(x + a, y + .02, z + b, c); cup(x - .24, y + .02, z + .10, 1); cup(x + .10, y + .02, z - .12, 0); cup(x + .13, y + .02, z + .31, 0);
    st.set([.02, .02, .021], .5).box([x - .10, y + .0225, z + .02], [.036, .0025, .075], { rot: .8, bev: .002 }); st.set([.5, .5, .48], .6); lathe([x + .0, y + .02, z + .05], [0, 1, 0], [[.0, .045], [.012, .055], [.024, .057], [.022, .050], [.008, .040], [.007, .001]], 20); }
  // two worn sails tied high between the trees, and lanterns on sticks that show the way out into the forest
  function deco() {
    const sail = (A, B, C, sag, col) => {                          // corners pulled tight, edges curve inwards, the belly hangs
      const N = 14, mid = [0, 1, 2].map(i => (A[i] + B[i] + C[i]) / 3), P = (i, j) => { const u = i / N, v = j / N, w = 1 - u - v, k = 1 - .30 * (4 * (u * v + v * w + w * u) - 9 * u * v * w * 1.2), p = [0, 1, 2].map(q => A[q] * w + B[q] * u + C[q] * v); const e = u * v + v * w + w * u - 6 * u * v * w, r = p.map((x, q) => x + (mid[q] - x) * e * .55); r[1] -= sag * 27 * u * v * w + .05 * Math.sin(u * 23 + v * 9) * (u * v + v * w + w * u) * 2; return r; };
      const nor = (i, j) => { const a = Math.min(i, N - 1 - j < i ? Math.max(0, i - 1) : i), b = Math.min(j, Math.max(0, N - 1 - a)); let n = nrm(crs(sub(P(a + 1, b), P(a, b)), sub(P(a, b + 1), P(a, b)))); return n[1] > 0 ? n : n.map(v => -v); };
      for (const s of [1, -1]) { st.set(col, .92, -8); const id = {}; for (let i = 0; i <= N; i++) for (let j = 0; j <= N - i; j++) { const n = nor(i, j); id[i + '_' + j] = st.vert(add(P(i, j), n, s * .006), n.map(v => v * s), i / N, j / N * 6); } const T = (a, b, c) => { const g = k => st.v.slice(k * 14, k * 14 + 3), n = crs(sub(g(b), g(a)), sub(g(c), g(a))); (n[1] * s > 0) ? st.i.push(a, b, c) : st.i.push(a, c, b); }; for (let i = 0; i < N; i++) for (let j = 0; j < N - i; j++) { T(id[i + '_' + j], id[(i + 1) + '_' + j], id[i + '_' + (j + 1)]); if (i + j < N - 1) T(id[(i + 1) + '_' + j], id[(i + 1) + '_' + (j + 1)], id[i + '_' + (j + 1)]); } }
      for (const c of [A, B, C]) { const d = nrm(sub(c, mid)); st.set([.42, .38, .30], .9, -8).tube([c, add(c, d, .5), add(add(c, d, 1.1), [0, 1, 0], .12)], .008, 5); }
    };
    sail([-3.35, 4.7, .15], [-.35, 5.35, 7.35], [-7.5, 4.5, 6.2], .32, [.40, .34, .27]); sail([3.35, 4.35, .2], [.55, 4.95, 7.3], [7.7, 5.0, 5.0], .36, [.30, .10, .075]);
    const g = Math.atan2(-.62 * SCENE_ROOM.rx, -.62 * SCENE_ROOM.rz);
    for (let k = 0; k < 9; k++) { const d = 8.3 + k * 1.75, o = (k & 1 ? 1 : -1) * R(.75, 1.0), a = g + .035 * Math.sin(k * .9), x = Math.sin(a) * d + Math.cos(a) * o, z = 2.6 + Math.cos(a) * d - Math.sin(a) * o, y = ground(x, z), h = R(.75, 1.0), l = [R(-.05, .05), h, R(-.05, .05)], q = add([x, y, z], [l[0] + .13, h - .05, l[2]]);
      st.set([.6, .57, .52], 1, BARK[1]).tube([[x, y - .1, z], add([x, y, z], l), add(q, [0, .055, 0])], [.018, .013, .008], 6, { vs: .7 }); st.set([.03, .03, .03], .5).tube([add(q, [0, .055, 0]), q], .004, 5);
      st.set([.035, .033, .03], .45); lathe(q, [0, -1, 0], [[-.02, .012], [0, .05], [.012, .055], [.016, .048]], 12); lathe(add(q, [0, -.135, 0]), [0, -1, 0], [[0, .046], [.004, .053], [.018, .053], [.019, .001]], 12); for (let c = 0; c < 4; c++) { const t = c * 1.571 + .4, e = [Math.cos(t) * .046, 0, Math.sin(t) * .046]; st.tube([add(q, e), add(add(q, e), [0, -.137, 0])], .0035, 4); }
      st.set([1, .48, .15], .5, -1, k === 5 ? .25 : 1.25).tube([add(q, [0, -.125, 0]), add(q, [0, -.10, 0]), add(q, [0, -.055, 0]), add(q, [0, -.03, 0])], [.022, .024, .017, .004], 9); }
  }
  deco();
  booth(); speaker(-2.52, -.82, .34); speaker(2.4, -1.08, -.16); clutter();

  // what one cannot walk through: circles [x, z, r] and turned boxes [x, z, half width, half depth, angle]
  const solid = [[0, DESK.z, 1.16, .39, 0], [-2.52, -.82, .30, .34, .34], [2.4, -1.08, .30, .34, -.16], [BAR[0], BAR[1], .47], [FIRE[0], FIRE[1], .46]];
  for (const p of [[-6.78, 5.42], [-6.44, 5.70], [-6.1, 5.98], [-5.78, 6.22], [-5.45, 6.45], [-5.09, 6.71], [-4.72, 6.98], [-7.0, 4.36], [-6.6, 4.36], [-7.9, -3.4], [-7.2, -3.85], [-6.6, -4.2], [-5.8, -4.45], [-5.0, -4.7], [7.6, 8.9], [6.7, 9.3]]) solid.push([...p, .22]);
  for (const k in kinds) if (kinds[k].t) for (const t of kinds[k].list) if (roomE(t[0], t[2]) < 1.35) solid.push([t[0], t[2], (+k[1] < 3 ? .27 : .19) * t[3]]);
  const props = [['barrel_03', ...FIRE, .95, .4], ['barrel_03', ...BAR, 1, 2.2], ['plastic_crate_02', BAR[0] - .82, BAR[1] - .38, .9, .72], ['plastic_crate_02', BAR[0] - .79, BAR[1] - .40, .9, 1.02, .235], ['plastic_crate_02', BAR[0] - 1.02, BAR[1] + .16, .9, 2.3],
    ['old_tyre', FIRE[0] - 1.9, FIRE[1] - .95, 1, 1.4, 'flat'], ['old_tyre', 6.5, 3.35, 1, .3, 'flat'], ['old_tyre', 6.42, 3.42, .97, 1.9, 'flat2'], ['portable_generator', 5.55, -3.05, 1, .84], ['barrel_03', -5.45, -2.75, .95, 1.2], ['barrel_03', -6.12, -2.32, .93, 4], ['barrel_03', 6.35, -1.3, .9, 2.6],
    ['plastic_crate_02', 1.62, -.88, .9, .35], ['plastic_crate_02', 1.66, -.90, .9, .12, .235], ['wooden_crate_02', -1.72, -1.62, .8, 1.12], ['wooden_crate_02', 5.92, 2.55, .72, .33],
    ['concrete_road_barrier_02', -7.05, .95, 1, 1.42], ['concrete_road_barrier_02', -7.3, 2.72, 1, 1.78], ['concrete_road_barrier_02', 6.35, 7.35, 1, .52], ['concrete_road_barrier_02', 7.35, 5.75, .96, 1.24], ['tree_stump_01', 5.05, .55, .72, 1], ['tree_stump_01', -4.35, 8.75, .7, 3], ['tree_stump_01', -6.3, -1.0, .55, 5],
    ['rock_moss_set_01', 7.9, -2.0, .46, 1], ['rock_moss_set_01', -7.75, -1.5, .4, 2.6], ['rock_moss_set_01', -7.1, 8.3, .5, 4], ['rock_moss_set_01', 8.0, 3.2, .3, 5], ['rock_moss_set_01', 2.6, -4.6, .34, 2.1]];
  function placeProps(meta, bin) {
    for (const [n, x, z, s, rot, y] of props) { if (typeof y === 'number') continue; const m = meta[n], a = m.s[0] * s / 2, b = m.s[2] * s / 2; if (y || /barrel|stump|rock/.test(n)) solid.push([x, z, Math.max(a, b) * (n[0] === 'r' ? .72 : y ? .8 : 1)]); else solid.push([x, z, a, b, rot]); }
    const dv = new DataView(bin); for (const [n, x, z, s, rot, y] of props) {
      const m = meta[n], c = Math.cos(rot), q = Math.sin(rot), o = st.n, flat = y === 'flat' || y === 'flat2', y2 = y === 'flat2' ? .165 : 0; let tint = [1, 1, 1]; if (n === 'plastic_crate_02') tint = [.95, .5, .12]; if (n === 'barrel_03') tint = x === FIRE[0] ? [.30, .17, .11] : [.7, .75, .8]; if (n[0] === 'c') tint = [.62, .63, .62];
      for (let k = 0; k < m.n; k++) { const b = m.v + k * 24; let p = [0, 4, 8].map(a => dv.getFloat32(b + a, true) * s), nn = [12, 13, 14].map(a => dv.getInt8(b + a) / 127); if (flat) { p = [p[0], -p[2] + .085, p[1] - .3]; nn = [nn[0], -nn[2], nn[1]]; }
        st.v.push(p[0] * c + p[2] * q + x, p[1] + ground(x, z) + (flat ? y2 : y || 0) - (n[0] === 'r' ? .06 : 0), p[2] * c - p[0] * q + z, nn[0] * c + nn[2] * q, nn[1], nn[2] * c - nn[0] * q, dv.getUint16(b + 16, true) / 65535, dv.getUint16(b + 18, true) / 65535, ...tint, 1, dv.getUint8(b + 20), 0); }
      const ix = new Uint16Array(bin, m.i, m.c); for (let k = 0; k < ix.length; k++) st.i.push(o + ix[k]); if (y == null || flat) blobs.push([x, z, Math.max(m.s[0], m.s[2]) * s * .62, .7]);
    }
  }
  const gm = (() => { const v = [], ix = [], N = 150, cell = .62, H = (x, z) => ground(x, z), far = i => { const t = Math.abs(i - N / 2) * cell, k = Math.max(0, (t - 31) / cell); return Math.sign(i - N / 2) * (k ? 31 + cell * 1.2 * (Math.pow(1.2, k) - 1) / .2 : t); }; for (let a = 0; a <= N; a++) for (let b = 0; b <= N; b++) { const x = far(b), z = far(a) + 2.6; v.push(x, H(x, z), z, ...nrm([H(x - .3, z) - H(x + .3, z), .6, H(x, z - .3) - H(x, z + .3)])); } for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) { const o = a * (N + 1) + b; ix.push(o, o + N + 1, o + 1, o + 1, o + N + 1, o + N + 2); }
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao); vb(new Float32Array(v)); at(0, 3, gl.FLOAT, false, 24, 0); at(1, 3, gl.FLOAT, false, 24, 12); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(ix), gl.STATIC_DRAW); gl.bindVertexArray(null); return { vao, n: ix.length }; })();

  // ---------------------------------------------------------------- people
  // Real recorded motions (Microsoft Rocketbox) on real skeletons, 52 bones each, worked out on the CPU and handed to the graphics chip as one small
  // texture. Dances run in time with the music, calm people only take a part of the dance, everybody goes through a list of motions of their own.
  let men = [], folk = [], moves = null; const ROWS = 64, NB = 52, B_ = {};
  // motions: name (m_/f_ is added), weight of the dance on top, what the legs do
  const ACTS = {
    dance: ['dancing_cool', 'dancing_neutral', 'dancing_affective|dancing_aggressive', 'dancing_neutral'], raver: ['dancing_aggressive|dancing_affective', 'dancing_cool', 'dancing_silly', 'dancing_aggressive|dancing_affective'], silly: ['dancing_silly', 'dancing_neutral'],
    beer: ['drink_idle', 'drink_drinking', 'drink_idle'], phone: ['cell_phone_textmessage'],
    talk: ['gestic_talk_neutral_02|gestic_talk_neutral_03', 'gestic_listen_neutral_01', 'gestic_talk_relaxed_01', 'gestic_laugh_low', 'idle_neutral_05|idle_neutral_06'], talk2: ['gestic_talk_cool|gestic_talk_excited_01', 'gestic_laugh_low', 'gestic_listen_relaxed_01'],
    listen: ['gestic_listen_relaxed_01', 'idle_neutral_02|idle_neutral_03', 'gestic_listen_neutral_01', 'idle_waiting_01'], idle: ['idle_waiting_01', 'idle_neutral_05|idle_neutral_06', 'idle_look_around_01'], drunk: ['idle_drunk_01|idle_neutral_06', 'gestic_laugh_low'],
    sit: ['sit_chair_idle_relaxed_01', 'sit_chair_idle_neutral_01|sit_chair_idle_neutral_02'], sit2: ['sit_chair_gestic_thoughtful|sit_chair_idle_neutral_02', 'sit_chair_idle_neutral_01|sit_chair_idle_relaxed_01'], dj: ['work_table', 'headphones_idle', 'work_table'],
  };
  const h1 = n => { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); }, vn = x => { const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return (h1(i) * (1 - u) + h1(i + 1) * u) * 2 - 1; };      // smooth noise -1..1
  function placeMen() {
    const nm = {}; men.forEach((m, k) => nm[m.name.replace('Female_', 'F').replace('Male_', 'M').replace('Adult_', '')] = k);
    moves.meta.bones.forEach((b, k) => B_[b] = k); moves.clips = {}; for (const c of moves.meta.clips) moves.clips[c.name] = { ...c, body: new Int16Array(moves.data, c.q, c.n * 88), hand: new Int16Array(moves.data, c.q + c.n * 176, Math.ceil(c.n / 3) * 120), pos: new Float32Array(moves.data, c.p, c.n * 3), len: c.n / moves.meta.fps };
    const C_ = { w: [.62, .62, .60], g: [.16, .55, .20], p: [.62, .07, .36], o: [.75, .24, .03], c: [.05, .42, .55], v: [.26, .08, .50], y: [.72, .55, .05], r: [.45, .03, .03], k: [.020, .020, .023], s: [.12, .13, .15], n: [.74, .40, .50], b: [.30, .46, .68], l: [.42, .58, .10] };
    // x, z, looks at x, z, motion, figure, how much dancing, outfit [top, trousers, extras, colour]
    const L = [
      // at the desk, close together
      [-1.62, 1.42, .1, -.7, 'dance', 'FParty_02', 1, [1, 0, 0, 'k']], [-.98, 1.18, 0, -.7, 'dance', 'M12', .95, [2, 14, 0, 'k']], [-.42, 1.62, -.1, -.7, 'raver', 'F08', 1, [8, 14, 0, 'w']], [.22, 1.22, 0, -.7, 'dance', 'M09t', .9, [6, 9, 0, 'k']], [.83, 1.50, .1, -.7, 'dance', 'F03', 1, [9, 10, 0, 'k']], [1.42, 1.14, .1, -.7, 'beer', 'M17', .75, [2, 14, 0, 'k']], [2.02, 1.66, .1, -.7, 'dance', 'M20', .8, [2, 15, 0, 'k']],
      [-2.18, 2.06, .1, -.7, 'beer', 'M04', .7, [2, 9, 2, 'k']], [-1.36, 2.18, -.1, -.7, 'dance', 'FParty_01', .95, [9, 0, 0, 'k']], [-.72, 2.46, -.2, -.7, 'raver', 'M10', 1, [5, 13, 0, 'k']], [.02, 2.14, .1, -.7, 'dance', 'F17', .95, [8, 9, 0, 'n']], [.60, 2.42, .2, -.7, 'beer', 'M16', .75, [3, 14, 0, 'r']], [1.26, 2.06, .2, -.7, 'raver', 'M18', .9, [2, 10, 0, 'k']], [1.72, 2.62, 1.0, 1.9, 'talk2', 'F13', .4, [1, 15, 2, 'k']], [2.46, 2.42, 1.8, 2.5, 'listen', 'M01', .45, [3, 9, 0, 'c']],
      [-1.86, 2.92, -.5, -.7, 'dance', 'M16h', .7, [6, 0, 0, 'w']], [-.22, 3.06, .1, -.7, 'silly', 'M12', .85, [2, 14, 1, 'k']], [.92, 3.22, .2, -.7, 'dance', 'F12', .85, [2, 9, 0, 'k']], [-1.02, 3.42, -.2, -.7, 'beer', 'F13', .8, [4, 9, 0, 'w']], [2.52, 3.36, .6, -.7, 'dance', 'FParty_02', .8, [7, 0, 0, 'k']], [.30, 3.86, .1, -.7, 'dance', 'M10', .75, [2, 13, 2, 'k']],
      // further back it gets loose
      [-2.95, 3.72, -3.5, 3.1, 'talk', 'M20', 0, [2, 14, 0, 's']], [-3.52, 3.14, -2.9, 3.8, 'beer', 'F08', 0, [8, 9, 0, 'r']], [-3.42, 4.02, -3.2, 3.3, 'listen', 'M09', 0, [2, 14, 0, 'k']], [3.92, 4.66, 2.4, 6.9, 'phone', 'M16', 0, [2, 14, 0, 'k']], [-.72, 4.62, -.1, -.7, 'dance', 'M18', .7, [5, 9, 0, 'w']], [-1.95, 4.45, -.4, 1, 'beer', 'F03', .6, [9, 9, 0, 'r']], [1.62, 4.62, .3, -.7, 'idle', 'M04', .5, [2, 14, 0, 's']], [1.52, 5.72, .8, 3, 'drunk', 'M17', .4, [2, 15, 0, 'g']],
      [3.36, .42, 1.2, 2.8, 'idle', 'M10', 0, [2, 13, 0, 'k']],
      // fire, bench, bar, a pair at the edge
      [FIRE[0] + 1.02, FIRE[1] - .40, ...FIRE, 'beer', 'M12', 0, [2, 9, 1, 's']], [FIRE[0] - .32, FIRE[1] - 1.12, ...FIRE, 'talk', 'F17', 0, [8, 14, 0, 'b']], [FIRE[0] + .72, FIRE[1] + .92, FIRE[0] - .4, FIRE[1] + .2, 'talk2', 'M01', 0, [3, 9, 0, 'w']], [-6.10, 6.00, ...FIRE, 'sit', 'M10', 0, [2, 9, 0, 'k'], { sit: 1 }], [-5.36, 6.50, FIRE[0] - .1, FIRE[1], 'sit2', 'F12', 0, [2, 9, 0, 'k'], { sit: 1 }],
      [BAR[0] + .80, BAR[1] + .26, ...BAR, 'beer', 'M20', 0, [2, 14, 0, 's']], [BAR[0] - .10, BAR[1] - .80, BAR[0] + .1, BAR[1], 'talk', 'FParty_01', 0, [9, 0, 0, 'k']], [BAR[0] + .40, BAR[1] + 1.02, BAR[0] + .2, BAR[1], 'listen', 'M18', 0, [2, 15, 0, 's']],
      [4.72, 6.72, 5.3, 7.0, 'talk', 'F08', 0, [8, 10, 2, 'k']], [5.36, 7.16, 4.6, 6.6, 'beer', 'M09', 0, [3, 14, 0, 'g']],
      [.02, -.72, 0, 1, 'dj', 'M09', .35, [2, 15, 0, 'k'], { dj: 1 }]];
    L.forEach(([x, z, tx, tz, act, who, w, fit, o], i) => {
      const ch = nm[who], M_ = men[ch], sd = .03 + .94 * ((i * .618034 + .11) % 1), m = { ch, row: i, x: x + (o ? 0 : R(-.06, .06)), z: z + (o ? 0 : R(-.06, .06)), sd, w, act, dj: 0, item: act === 'beer' ? 1 : act === 'phone' ? 2 : 0, tint: C_[fit[3]], wear: fit[2] + fit[0] * 16 + fit[1] * 256 + (o?.dj ? 4096 : 0) + (M_.female ? 16384 : 0) + ((fit[0] === 2 || fit[0] === 3) && !(fit[2] & 1) ? 8192 : 0), s: .965 + .06 * ((sd * 7.7) % 1), gy: 0, yo: 0, ...o };
      m.rot = Math.atan2(tx - x, tz - z) + (o || !w ? 0 : R(-.34, .34)); const g = M_.female ? 'f_' : 'm_', C = n => { const a = n.split('|'); return moves.clips[g + a[0]] || moves.clips[g + a[1]] || moves.clips['m_' + a[0]] || moves.clips['f_' + a[0]]; };
      m.list = ACTS[act].map(C).filter(Boolean); m.li = Math.floor(sd * 53) % m.list.length; m.ct = sd * 31 % m.list[m.li].len; m.left = R(4, 15); m.mix = 1;
      m.groove = w > 0 && !m.list[0].beat ? moves.clips[g + 'dancing_neutral'] : null; m.calm = w > 0 && m.list[0].beat ? moves.clips[M_.female ? 'f_idle_neutral_03' : 'm_idle_neutral_02'] : null; m.gt = sd * 40; m.half = sd > .72 ? 2 : 1;
      m.Q = new Float32Array(NB * 4); m.pel = [0, 0, 0]; folk.push(m);
    });
    folk.forEach(m => { const n = folk.filter(q => q !== m && !q.dj).map(q => [Math.hypot(q.x - m.x, q.z - m.z), q]).filter(q => q[0] < 1.9).sort((a, b) => a[0] - b[0]).slice(0, 2); m.pals = n.map(q => [q[1].x, q[1].z]); m.palsM = n.map(q => q[1]); });
  }
  // --- small quaternion and vector helpers on flat arrays
  const qG = new Float32Array(NB * 4), pG = new Float32Array(NB * 3), NF = 20, PW = (NB + NF) * 3, poseData = new Float32Array(PW * 4 * ROWS), LEGS = new Uint8Array(NB), RARM = new Uint8Array(NB), FLAT = new Uint8Array(NB);
  const qmul = (o, i, a, j, b, k) => { const x = a[j], y = a[j + 1], z = a[j + 2], w = a[j + 3], X = b[k], Y = b[k + 1], Z = b[k + 2], W = b[k + 3]; o[i] = w * X + x * W + y * Z - z * Y; o[i + 1] = w * Y - x * Z + y * W + z * X; o[i + 2] = w * Z + x * Y - y * X + z * W; o[i + 3] = w * W - x * X - y * Y - z * Z; };
  const qrot = (q, i, v) => { const x = q[i], y = q[i + 1], z = q[i + 2], w = q[i + 3], a = 2 * (y * v[2] - z * v[1]), b = 2 * (z * v[0] - x * v[2]), c = 2 * (x * v[1] - y * v[0]); return [v[0] + w * a + y * c - z * b, v[1] + w * b + z * a - x * c, v[2] + w * c + x * b - y * a]; };
  const qaxes = (x, y, z) => { const t = x[0] + y[1] + z[2]; let q; if (t > 0) { const s = Math.sqrt(t + 1) * 2; q = [(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, s / 4]; } else if (x[0] > y[1] && x[0] > z[2]) { const s = Math.sqrt(1 + x[0] - y[1] - z[2]) * 2; q = [s / 4, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s]; } else if (y[1] > z[2]) { const s = Math.sqrt(1 + y[1] - x[0] - z[2]) * 2; q = [(y[0] + x[1]) / s, s / 4, (z[1] + y[2]) / s, (z[0] - x[2]) / s]; } else { const s = Math.sqrt(1 + z[2] - x[0] - y[1]) * 2; q = [(z[0] + x[2]) / s, (z[1] + y[2]) / s, s / 4, (x[1] - y[0]) / s]; } return q; };
  function limb(S, H, l1, l2, pole) {                              // two-bone reach: the middle joint and the point that was really reached
    const d = sub(H, S), D = len(d) || 1e-4, u = d.map(v => v / D), L = Math.max(Math.min(D, (l1 + l2) * .995), Math.abs(l1 - l2) + .02), p = nrm(add(pole, u, -dot(pole, u))), c = (l1 * l1 + L * L - l2 * l2) / (2 * L), h = Math.sqrt(Math.max(0, l1 * l1 - c * c)); return { K: add(add(S, u, c), p, h), E: add(S, u, L), hinge: nrm(crs(u, p)) };
  }
  // blends one motion at a time t into the pose with weight w (per bone, if a mask is given)
  function sample(c, t, Q, pel, w, mask) {
    const F_ = ((t % c.len + c.len) % c.len) * moves.meta.fps, f0 = Math.floor(F_) % c.n, f1 = (f0 + 1) % c.n, k = F_ - Math.floor(F_), nh = Math.ceil(c.n / 3), H_ = Math.min(nh - .001, F_ / 3), g0 = Math.floor(H_) % nh, g1 = (g0 + 1) % nh, kh = H_ - Math.floor(H_);
    if (pel) { const v = mask ? w * mask[0] / 255 : w; for (let a = 0; a < 3; a++) pel[a] += (c.pos[f0 * 3 + a] * (1 - k) + c.pos[f1 * 3 + a] * k - pel[a]) * v; }
    for (let b = 0; b < NB; b++) {
      const v = mask ? w * mask[b] / 255 : w; if (v < .002) continue; const A = b < 22 ? c.body : c.hand, i = b < 22 ? (f0 * 22 + b) * 4 : (g0 * 30 + b - 22) * 4, j = b < 22 ? (f1 * 22 + b) * 4 : (g1 * 30 + b - 22) * 4, r = b < 22 ? k : kh, o = b * 4; let s = A[i] * A[j] + A[i + 1] * A[j + 1] + A[i + 2] * A[j + 2] + A[i + 3] * A[j + 3] < 0 ? -r : r;
      let x = (A[i] * (1 - r) + A[j] * s) / 32767, y = (A[i + 1] * (1 - r) + A[j + 1] * s) / 32767, z = (A[i + 2] * (1 - r) + A[j + 2] * s) / 32767, q = (A[i + 3] * (1 - r) + A[j + 3] * s) / 32767;
      if (v < .998) { const e = Q[o] * x + Q[o + 1] * y + Q[o + 2] * z + Q[o + 3] * q < 0 ? -v : v; x = Q[o] * (1 - v) + x * e; y = Q[o + 1] * (1 - v) + y * e; z = Q[o + 2] * (1 - v) + z * e; q = Q[o + 3] * (1 - v) + q * e; }
      const l = 1 / Math.sqrt(x * x + y * y + z * z + q * q); Q[o] = x * l; Q[o + 1] = y * l; Q[o + 2] = z * l; Q[o + 3] = q * l;
    }
  }
  // Somebody walks through the crowd (o.walk): people make room, stumble when they are bumped into, look at whoever did it and go back to their place later
  const jointOf = (m, name) => { const I = men[m.ch].b[B_[name]].i, b = [0, 1, 2].map(c => -(I[c] * I[3] + I[4 + c] * I[7] + I[8 + c] * I[11])), k = (m.row * PW + B_[name] * 3) * 4; return [0, 1, 2].map(r => poseData[k + r * 4] * b[0] + poseData[k + r * 4 + 1] * b[1] + poseData[k + r * 4 + 2] * b[2] + poseData[k + r * 4 + 3]); };      // where a joint is in the world right now
  const headOf = m => m.hd ? [m.hd[0], m.hd[1] + .10, m.hd[2], m.rot + m.gy] : [m.x, 1.6, m.z, m.rot];
  const PR_ = .23, MR = .20; let bumps = [];
  function outOf(p, r) {                                           // pushes a circle out of everything solid; true if it touched something
    let hit = false; for (const s of solid) {
      const dx = p.x - s[0], dz = p.z - s[1]; if (s.length === 3) { const R_ = s[2] + r, d2 = dx * dx + dz * dz; if (d2 < R_ * R_) { const d = Math.sqrt(d2) || 1e-4; p.x = s[0] + dx / d * R_; p.z = s[1] + dz / d * R_; hit = true; } continue; }
      if (dx * dx + dz * dz > (s[2] + s[3] + r) ** 2) continue; const c = Math.cos(s[4]), q = Math.sin(s[4]), u = dx * c - dz * q, v = dx * q + dz * c, cu = Math.max(-s[2], Math.min(s[2], u)), cv = Math.max(-s[3], Math.min(s[3], v)); let nu = u - cu, nv = v - cv, d = Math.hypot(nu, nv); if (d >= r) continue; hit = true; let U, V;
      if (d > 1e-4) { U = cu + nu / d * r; V = cv + nv / d * r; } else if (s[2] - Math.abs(u) < s[3] - Math.abs(v)) { U = (u < 0 ? -1 : 1) * (s[2] + r); V = v; } else { U = u; V = (v < 0 ? -1 : 1) * (s[3] + r); }
      p.x = s[0] + U * c + V * q; p.z = s[1] - U * q + V * c;
    }
    for (const l of lampBlobs) { const dx = p.x - l[0], dz = p.z - l[1], d = Math.hypot(dx, dz), R_ = .10 + r; if (d < R_) { p.x = l[0] + dx / (d || 1) * R_; p.z = l[1] + dz / (d || 1) * R_; hit = true; } }
    const e = roomE(p.x, p.z), m = 1.03; if (e > m) { p.x = SCENE_ROOM.c[0] + (p.x - SCENE_ROOM.c[0]) * m / e; p.z = SCENE_ROOM.c[1] + (p.z - SCENE_ROOM.c[1]) * m / e; hit = true; } return hit;
  }
  function walkStep(p, dt, crowd) {                                // p = { x, z, vx, vz } moves on, slides along walls and shoves people
    const n = Math.max(1, Math.ceil(Math.hypot(p.vx, p.vz) * dt / .06)); for (let k = 0; k < n; k++) {
      const h = dt / n; p.x += p.vx * h; p.z += p.vz * h; const x0 = p.x, z0 = p.z; outOf(p, PR_);
      if (crowd) for (const m of folk) {
        if (m.dj || !m.st) continue; let dx = m.x - p.x, dz = m.z - p.z, d = Math.hypot(dx, dz) || 1e-4, R_ = PR_ + (m.sit ? .26 : MR); if (d > 1.2) continue;
        if (d >= R_) { const q = headOf(m); dx = q[0] - p.x; dz = q[2] - p.z; d = Math.hypot(dx, dz) || 1e-4; R_ = .31; if (m.sit || d >= R_) continue; } const nx = dx / d, nz = dz / d, o = R_ - d, S = m.st, into = Math.max(0, p.vx * nx + p.vz * nz), fresh = clock_ - S.hit > .9;
        const give = m.sit ? 0 : .62; m.x += nx * o * give; m.z += nz * o * give; p.x -= nx * o * (1 - give); p.z -= nz * o * (1 - give); p.vx -= nx * into * .55; p.vz -= nz * into * .55;
        if (into > .22) { S.vx += nx * into * (m.sit ? 0 : .8); S.vz += nz * into * (m.sit ? 0 : .8); if (fresh) { S.n = clock_ - S.hit < 12 ? S.n + 1 : 1; S.hit = clock_; S.lvx += nx * Math.min(2.6, into * 1.5); S.lvz += nz * Math.min(2.6, into * 1.5); S.until = clock_ + 2.4 + 2.2 * m.sd + Math.min(3, S.n) * .7; const q = nx * p.vz - nz * p.vx > 0 ? -1 : 1; S.ax = nx * .30 - nz * q * .26; S.az = nz * .30 + nx * q * .26; S.away = 1; bumps.push({ x: m.x, y: 1.6 * m.s, z: m.z, v: into, female: men[m.ch].female, n: S.n, sd: m.sd }); } }
      }
      outOf(p, PR_);
    } return p;
  }
  let clock_ = 0;
  function moveCrowd(o, dt) {
    clock_ = o.t; const w = o.walk; for (const m of folk) m.st ||= { hx: m.x, hz: m.z, hr: m.rot, vx: 0, vz: 0, lx: 0, lz: 0, lvx: 0, lvz: 0, hit: -99, until: -99, ax: 0, az: 0, away: 0, n: 0, ann: 0, walk: 0, wt: m.sd * 9, look: 0 };
    if (!o.crowd || dt <= 0) return; const pv = w ? Math.hypot(w.vx, w.vz) : 0;
    for (const m of folk) {
      if (m.dj) continue; const S = m.st, t = o.t, mad = t < S.until; let tx = S.hx, tz = S.hz, d = 99, ang = 0;
      if (!m.sit) { const a = m.w > 0 ? .10 : .035; tx += a * vn(t * .045 + m.sd * 90); tz += a * vn(t * .039 + m.sd * 70 + 9); }
      if (w) {
        const dx = w.x - m.x, dz = w.z - m.z; d = Math.hypot(dx, dz) || 1e-3; ang = Math.atan2(dx, dz);
        if (S.away && (mad || d < .95)) { tx = S.hx + S.ax; tz = S.hz + S.az; } else if (S.away) S.away = 0;
        // somebody comes straight at them: most people take a small step to the side in time
        if (!m.sit && pv > .5 && d < 1.15 && (m.sd * 5.3) % 1 > .22) { const c = -(w.vx * dx + w.vz * dz) / (pv * d); if (c > .6) { const s = (w.vx * -dz + w.vz * dx) / pv, q = s >= 0 ? 1 : -1, k = (1.15 - d) * .75 * smooth(.6, .85, c); S.vx += (w.vz / pv * -q * k - w.vx / pv * -.15 * k) * dt * 9; S.vz += (-w.vx / pv * -q * k - w.vz / pv * -.15 * k) * dt * 9; } }
        if (d < .62 && !m.sit) { tx = m.x - dx / d * (.66 - d); tz = m.z - dz / d * (.66 - d); }                 // nobody likes to be breathed on
      }
      if (!m.sit) {
        const ex = tx - m.x, ez = tz - m.z, l = Math.hypot(ex, ez) || 1e-4, v = Math.min(mad ? .75 : .55, l * (l > .16 ? 2.2 : 1.1)), k = 1 - Math.exp(-dt * (l > .16 ? 5 : 3)); S.vx += (ex / l * v - S.vx) * k; S.vz += (ez / l * v - S.vz) * k; const sp = Math.hypot(S.vx, S.vz), mx = 1.9; if (sp > mx) { S.vx *= mx / sp; S.vz *= mx / sp; }
        m.x += S.vx * dt; m.z += S.vz * dt;
      }
      // the body gives way and swings back
      for (const a of ['x', 'z']) { S['lv' + a] += (-S['l' + a] * 42 - S['lv' + a] * 7.5) * dt; S['l' + a] += S['lv' + a] * dt; }
      S.ann += ((mad ? 1 : 0) - S.ann) * (1 - Math.exp(-dt * (mad ? 7 : 1.6)));
      const glance = w && d < 2.1 && h1(Math.floor(t / 2.7 + m.sd * 17) + m.sd * 31) > (d < 1.1 ? .35 : .68); S.look += ((mad ? 1 : glance ? .85 : 0) - S.look) * (1 - Math.exp(-dt * (mad ? 9 : 4))); S.ang = ang;
      const wr = q => Math.atan2(Math.sin(q), Math.cos(q)); let to = S.hr; if (w && mad && !m.sit) { const q = wr(ang - S.hr); to = S.hr + Math.sign(q) * Math.max(0, Math.abs(q) - .55); } else if (S.walk > .5 && !m.sit) { const q = wr(Math.atan2(S.vx, S.vz) - S.hr); if (Math.abs(q) < 1.9) to = S.hr + q * .5; }
      if (!m.sit) m.rot += wr(to - m.rot) * (1 - Math.exp(-dt * (mad ? 4.5 : 2.2)));
    }
    for (let i = 0; i < folk.length; i++) for (let j = i + 1; j < folk.length; j++) {                // people do not stand inside each other either
      const a = folk[i], b = folk[j]; if (a.dj || b.dj) continue; const dx = b.x - a.x, dz = b.z - a.z, d2 = dx * dx + dz * dz; if (d2 > .2) continue; const d = Math.sqrt(d2) || 1e-3, R_ = Math.min(.42, .94 * Math.hypot(b.st.hx - a.st.hx, b.st.hz - a.st.hz)); if (d >= R_) continue; const o_ = (R_ - d) * .5, u = dx / d * o_, v = dz / d * o_; if (!a.sit) { a.x -= u; a.z -= v; } if (!b.sit) { b.x += u; b.z += v; }
    }
    for (const m of folk) { if (m.dj || m.sit) continue; const S = m.st; if (Math.hypot(m.x - S.hx, m.z - S.hz) > .12) outOf(m, MR); const px = S.px ?? m.x, pz = S.pz ?? m.z, sp = Math.hypot(m.x - px, m.z - pz) / dt; S.px = m.x; S.pz = m.z; S.sp = (S.sp || 0) + (Math.min(2, sp) - (S.sp || 0)) * (1 - Math.exp(-dt * 12)); S.walk += (smooth(.17, .42, S.sp) - S.walk) * (1 - Math.exp(-dt * 10)); S.dir = Math.cos(Math.atan2(S.vx, S.vz) - m.rot) < -.25 ? -1 : 1; }
  }
  // The face lives: lids blink, eyes jump from one thing to the next and hold on to whoever is looked at, the mouth talks, smiles or sulks.
  // Every bone of the face sits on the head and adds a small turn or push of its own (order as FACE in the exporter)
  function face(m, M_, o, t, dt) {
    const S = m.st || {}, F = m.fc ||= { bl: 0, next: 1 + 5 * m.sd, on: -1, gx: 0, gy: 0, tx: 0, ty: 0, sac: 0, sm: 0, jaw: 0, br: 0, sq: 0, rest: [.10, .34, .02, .22, .42, .15][Math.floor(m.sd * 97) % 6], up: 0 }, P = M_.face, h = (m.row * PW + B_.Head * 3) * 4, D = poseData, mad = S.ann || 0, sd = m.sd, on = (a, b, k) => a + (b - a) * (1 - Math.exp(-dt * k));
    // eyes: contact with the camera or a friend, otherwise small jumps
    let aim = null; if (o.walk && S.look > .25) aim = o.pos; else if (Math.abs(m.gy) > .12 && m.palsM?.length) { const q = m.palsM[Math.floor(t / 8.6 + sd * 20) % m.palsM.length]; if (q.hd) aim = [q.hd[0], q.hd[1] + .09, q.hd[2]]; }
    let jump = false; if ((F.sac -= dt) < 0) { F.sac = aim ? .25 + 1.1 * Math.random() : .5 + 2.4 * Math.random() ** 2; jump = true; F.rx = (Math.random() - .5) * (aim ? .07 : .52); F.ry = (Math.random() - .55) * (aim ? .05 : .22); }
    F.tx = F.rx || 0; F.ty = F.ry || 0; if (aim) { const e = [aim[0] - D[h + 3], aim[1] - D[h + 7], aim[2] - D[h + 11]], q = [0, 1, 2].map(c => (D[h + c] * e[0] + D[h + 4 + c] * e[1] + D[h + 8 + c] * e[2]) / (m.s * m.s)), dx = q[0], dy = q[1] - P[0][1], dz = q[2] - P[0][2], yw = Math.atan2(dx, dz), pt = Math.atan2(dy, Math.hypot(dx, dz)); if (Math.abs(yw) < 1.15) { F.tx += Math.max(-.60, Math.min(.60, yw)); F.ty += Math.max(-.38, Math.min(.30, pt)); } }
    const d0 = Math.hypot(F.tx - F.gx, F.ty - F.gy); F.gx = on(F.gx, F.tx, 38); F.gy = on(F.gy, F.ty, 38); if (jump && d0 > .33 && Math.random() < .5) F.next = Math.min(F.next, .02);       // a big jump of the eyes often comes with a blink
    F.next -= dt; if (F.next < 0) { F.on = 0; F.next = Math.random() < .14 ? .28 : 1.8 + 4.6 * Math.random(); } if (F.on >= 0) { F.on += dt; F.bl = F.on < .07 ? F.on / .07 : F.on < .10 ? 1 : Math.max(0, 1 - (F.on - .10) / .15); if (F.on > .26) F.on = -1; } else F.bl = 0;
    // mouth and brows
    const c = m.list[m.li], talk = !mad && /talk/.test(c.name) ? smooth(-.15, .25, vn(t * .55 + sd * 40)) : 0, laugh = /laugh/.test(c.name) ? 1 : 0, sing = m.w > .6 && !m.dj ? smooth(.45, .7, vn(t * .13 + sd * 77)) : 0, fresh = Math.max(0, 1 - (t - (S.hit ?? -99)) / .5);
    F.sm = on(F.sm, mad > .3 ? -.45 : laugh ? 1 : Math.max(F.rest, .75 * smooth(.25, .75, vn(t * .10 + sd * 61))) * (m.act === 'phone' ? .4 : 1), 3); F.jaw = on(F.jaw, fresh > 0 && mad > .02 ? .55 : talk * Math.max(0, .30 + .70 * vn(t * 7.3 + sd * 9)) + laugh * (.24 + .14 * vn(t * 6)) + sing * Math.max(0, .15 + .5 * vn(t * 4.1 + sd * 5)), 22);
    F.br = on(F.br, fresh > 0 && mad > .02 ? .9 : mad > .3 ? -1 : .35 * vn(t * .23 + sd * 21) + talk * .5 * vn(t * 1.1 + sd * 3), 9); F.sq = on(F.sq, mad > .3 && !fresh ? .30 : .08 + .30 * Math.max(0, F.sm), 6);
    const sm = F.sm, sp = Math.max(0, sm), sn = Math.min(0, sm), jw = F.jaw * .135, bu = Math.max(0, F.br), bd = Math.min(0, F.br), lid = Math.min(1, F.bl + F.sq * .22), ld = -F.gy;
    const put = (k, c0, ax, ay, d) => {                          // turn by ax (down) and ay (sideways) around c0, then push by d
      const cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay), R_ = [cy, sy * sx, sy * cx, 0, cx, -sx, -sy, cy * sx, cy * cx], w = [0, 1, 2].map(r => c0[r] + d[r] - R_[r * 3] * c0[0] - R_[r * 3 + 1] * c0[1] - R_[r * 3 + 2] * c0[2]), i = (m.row * PW + (NB + k) * 3) * 4;
      for (let r = 0; r < 3; r++) { const a = D[h + r * 4], b = D[h + r * 4 + 1], c1 = D[h + r * 4 + 2]; for (let q = 0; q < 3; q++) D[i + r * 4 + q] = a * R_[q] + b * R_[3 + q] + c1 * R_[6 + q]; D[i + r * 4 + 3] = a * w[0] + b * w[1] + c1 * w[2] + D[h + r * 4 + 3]; } };
    const Z = [0, 0, 0], cm = .01; for (let e = 0; e < 2; e++) { const x = e ? -1 : 1, C = P[e]; put(e, C, ld, F.gx, Z); put(2 + e, C, lid * .92 + Math.max(-.12, ld * .55), F.gx * .12, Z); put(4 + e, C, -lid * .20 - sp * .10 + Math.max(0, ld) * .2, 0, Z);
      put(6 + e, P[6 + e], 0, 0, [x * bd * .16 * cm, (bu * .45 + bd * .30) * cm, bd * -.05 * cm]); put(8 + e, P[8 + e], 0, 0, [0, (bu * .40 + bd * .05) * cm, 0]); put(11 + e, P[11 + e], 0, 0, [x * .10 * sp * cm, .36 * sp * cm, .16 * sp * cm]);
      put(13 + e, P[15], jw * .55, 0, [x * (.46 * sp - .10 * F.jaw) * cm, (.52 * sp + .30 * sn) * cm, -.22 * sp * cm]); put(18 + e, P[18 + e], 0, 0, [x * .10 * sp * cm, .20 * sp * cm, .04 * sp * cm]); }
    put(10, P[10], 0, 0, [0, (bu * .30 + bd * .25) * cm, 0]); put(15, P[15], jw, 0, Z); put(16, P[15], jw * 1.05, 0, [0, .06 * sp * cm, 0]); put(17, P[17], 0, 0, [0, (.07 * sp + .05 * F.jaw) * cm, -.05 * sp * cm]);
  }
  // where the DJ's hands go, in metres from the DJ: wheel, equaliser, faders, start button, edge of the desk
  const DJH = [[.345, 1.045, .56], [.09, 1.075, .62], [.05, 1.055, .47], [.235, 1.045, .45], [.42, .99, .36], [.33, 1.05, .69]];
  let beatV = 2.1, beatL = null;
  function posePeople(o) {
    const t = o.t % 36000, dt = Math.min(.1, Math.max(0, o.t - (posePeople.t ?? o.t))); posePeople.t = o.t; if (!LEGS[0]) { for (const b in B_) { LEGS[B_[b]] = b === 'Pelvis' ? 255 : /Thigh|Calf|Foot|Toe/.test(b) ? 255 : b === 'Spine' ? 200 : b === 'Spine1' ? 150 : b === 'Spine2' ? 90 : /L (Clav|Upper|Fore|Hand)/.test(b) ? 150 : 0; FLAT[B_[b]] = /^R Finger[1-4]/.test(b) ? 255 : 0; RARM[B_[b]] = /^R (Clav|Upper|Fore|Hand|Finger)/.test(b) ? 255 : 0; } }
    if (beatL != null && dt > 0) { const v = (o.beat - beatL) / dt; if (v > .5 && v < 5) beatV += (v - beatV) * .03; } beatL = o.beat;
    const pace = c => { const base = 1 / c.beat[0]; let v = beatV; while (v / base > 1.42) v /= 2; while (v / base < .7) v *= 2; return v / base; };
    const step_ = (c, ct, off) => { if (!c.beat) return ct + dt * (.92 + .16 * off); const k = pace(c) / (beatV * c.beat[0]), e = (ct - c.beat[1]) / c.beat[0] - o.beat * k + (off - .5) * .12, er = e - Math.round(e); return ct + dt * c.beat[0] * beatV * k * (1 - .5 * er); };        // k = dance beats per music beat (half, whole, double); pulled gently onto the beat
    moveCrowd(o, dt);
    for (const m of folk) {
      if (!o.crowd && !m.dj || m.dj && o.walk) continue; const M_ = men[m.ch], B = M_.b, Q = m.Q, sd = m.sd; let c = m.list[m.li];
      // next motion of the list, soft change
      m.ct = step_(c, m.ct, sd); m.left -= dt; if (m.prev) { m.pt = step_(m.prev, m.pt, sd); m.mix += dt / .9; if (m.mix >= 1) { m.prev = null; m.mix = 1; } }
      if (m.left < 0 && !m.prev && m.list.length > 1) { m.prev = c; m.pt = m.ct; m.mix = 0; m.li = (m.li + 1) % m.list.length; c = m.list[m.li]; m.ct = c.beat ? m.pt : 0; m.left = /drinking|laugh/.test(c.name) ? c.len - .9 : Math.min(c.len * 2, 7 + 14 * h1(t + sd)) - .9; }
      const mx = m.mix * m.mix * (3 - 2 * m.mix), first = m.prev || c; sample(first, m.prev ? m.pt : m.ct, Q, m.pel, 1); if (m.prev) sample(c, m.ct, Q, m.pel, mx);
      if (m.calm) sample(m.calm, t * .9 + sd * 60, Q, m.pel, (1 - m.w) * (.75 + .25 * vn(t * .07 + sd * 30)));                     // calm dancers: only a part of the dance
      if (m.groove) { m.gt = step_(m.groove, m.gt, sd); sample(m.groove, m.gt, Q, m.pel, m.w, LEGS); }                          // drinking or listening, but the legs move along
      if (m.item === 2) sample(moves.clips[M_.female ? 'f_idle_neutral_03' : 'm_idle_neutral_02'], 2, Q, null, .9, FLAT);
      const S = m.st, idle = moves.clips[M_.female ? 'f_idle_neutral_03' : 'm_idle_neutral_02']; if (S.ann > .01 && !m.sit && !m.dj) sample(idle, t * .9 + sd * 60, Q, m.pel, S.ann * .9);      // bumped into: the dance stops for a moment
      if (S.walk > .01) { const c_ = moves.clips[M_.female ? 'f_walk_stroll_01' : 'm_walk_stroll_01']; S.wt += dt * S.dir * Math.max(.75, Math.min(1.9, S.sp / (M_.female ? .88 : .67))); sample(c_, S.wt, Q, null, S.walk, LEGS); }
      // look: to a friend now and then, otherwise where the motion looks
      let gy = 0; if (m.pals.length && !m.dj && h1(Math.floor(t / 4.3 + sd * 40) + sd * 9) > .52) { const p = m.pals[Math.floor(t / 8.6 + sd * 20) % m.pals.length]; gy = Math.atan2(p[0] - m.x, p[1] - m.z) - m.rot; gy = Math.atan2(Math.sin(gy), Math.cos(gy)); gy = Math.abs(gy) > 1.9 ? 0 : Math.max(-.95, Math.min(.95, gy)); } if (S.look > .02 && o.walk) { let q = S.ang - m.rot; q = Math.atan2(Math.sin(q), Math.cos(q)); if (Math.abs(q) < 2.3 || S.ann > .3) gy += (Math.max(-1.2, Math.min(1.2, q)) - gy) * S.look; } m.gy += (gy - m.gy) * (1 - Math.exp(-dt * (S.ann > .3 ? 7 : 3.2)));
      // groove: knees give on the beat, chest and head go with it, the weight moves from side to side. Everybody has an own strength that comes and goes
      const live = (m.dj ? .75 : m.w > 0 ? m.w : m.act === 'phone' || m.sit ? 0 : .10) * (1 - Math.max(S.ann * .9, S.walk * .7)), lc = Math.cos(m.rot), ls = Math.sin(m.rot), bx = (S.lx * ls + S.lz * lc) * .55, bz = -(S.lx * lc - S.lz * ls) * .55, lean2 = Math.abs(bx) + Math.abs(bz) > .004, gs = live * (.62 + .38 * vn(t * .11 + sd * 50)) * (.75 + .5 * (o.bounce - .3)), ph = (o.beat - .06 + (sd - .5) * .10) / (m.half === 2 && !m.dj ? 2 : 1), hit = Math.pow(.5 + .5 * Math.cos(ph * 6.2832), 1.6), side = Math.sin(ph * 3.1416 + sd * 6.3), drop = gs * hit * (m.dj ? .024 : .056);
      const nod = gs * (.25 * hit - .07) + (m.dj ? -.42 * smooth(.62, .8, h1(Math.floor(t / 5.2) + 3) ) * Math.sin(Math.PI * Math.min(1, (t / 5.2) % 1)) : 0), chest = gs * (.075 * hit - .02), sway = gs * .055 * side, turn = gs * .09 * Math.sin(ph * 3.1416 + sd * 6.3 + .7);
      const lean = (i, x, y, z) => { const n = Math.sqrt(1 - Math.min(.9, x * x + y * y + z * z) / 4), q = [0, 0, 0, 0]; qmul(q, 0, [x / 2, y / 2, z / 2, n], 0, qG, i); qG.set(q, i); };
      // chain of bones
      const base = m.sit ? 0 : 0; for (let b = 0; b < NB; b++) {
        const e = B[b], i = b * 4, j = b * 3; if (e.p < 0) { qG.set(Q.subarray(0, 4), 0); const k = e.t[1] / (M_.female ? .9235 : .915); pG[0] = m.pel[0] * k + gs * .022 * side; pG[1] = m.pel[1] * k - drop; pG[2] = m.pel[2] * k; continue; }
        const P_ = e.p * 4, v = qrot(qG, P_, e.t); pG[j] = pG[e.p * 3] + v[0]; pG[j + 1] = pG[e.p * 3 + 1] + v[1]; pG[j + 2] = pG[e.p * 3 + 2] + v[2]; qmul(qG, i, qG, P_, Q, i);
        if (lean2 && (b === B_.Spine || b === B_.Spine1 || b === B_.Spine2)) lean(i, bx * .5, 0, bz * .5); else if (lean2 && b === B_.Neck) lean(i, -bx * .35, 0, -bz * .35);
        if (gs > .01) {
          if (b === B_.Spine1 || b === B_.Spine2) lean(i, chest, turn, -sway);
          else if (b === B_.Neck || b === B_.Head) lean(i, nod * .5, 0, sway * .5);
          else if (b === B_['L Foot'] || b === B_['R Foot']) {                                       // feet stay where they are, the knees bend
            const c_ = e.p, h_ = B[c_].p, S = [pG[h_ * 3], pG[h_ * 3 + 1], pG[h_ * 3 + 2]], K0 = [pG[c_ * 3], pG[c_ * 3 + 1], pG[c_ * 3 + 2]], W0 = [pG[j], pG[j + 1], pG[j + 2]], T0 = [W0[0] - gs * .022 * side, W0[1] + drop, W0[2]], l1 = len(sub(K0, S)), l2 = len(sub(W0, K0)), md = mix(S, W0, .5), pole = sub(K0, md); pole[2] += .03;
            const K = limb(S, T0, l1, l2, pole), rot = (b_, a, c2) => { const u = nrm(a), v = nrm(c2), x = crs(u, v), w = 1 + u[0] * v[0] + u[1] * v[1] + u[2] * v[2], l = Math.hypot(...x, w), q = [0, 0, 0, 0]; qmul(q, 0, [x[0] / l, x[1] / l, x[2] / l, w / l], 0, qG, b_ * 4); qG.set(q, b_ * 4); };
            rot(h_, sub(K0, S), sub(K.K, S)); rot(c_, sub(W0, K0), sub(K.E, K.K)); for (let a = 0; a < 3; a++) { pG[c_ * 3 + a] = K.K[a]; pG[j + a] = K.E[a]; }
          }
        }
        if (b === B_.Neck || b === B_.Head) { const a = m.gy * (b === B_.Neck ? .28 + .14 * S.look : .30 + .24 * S.look), y = [0, Math.sin(a), 0, Math.cos(a)], q = [0, 0, 0, 0]; qmul(q, 0, y, 0, qG, i); qG.set(q, i); }
        // phone: the screen is turned to the eyes
        if (m.item === 2 && b === B_['R Hand']) { const y = nrm([-pG[j], 1.62 - pG[j + 1], .10 - pG[j + 2]]), z = nrm(add([0, 1, 0], y, -y[1])), q = qaxes(crs(y, z), y, z), d = qG[i] * q[0] + qG[i + 1] * q[1] + qG[i + 2] * q[2] + qG[i + 3] * q[3] < 0 ? -.8 : .8, a = [0, 1, 2, 3].map(k => qG[i + k] * .2 + q[k] * d), l = Math.hypot(...a); a.forEach((v, k) => qG[i + k] = v / l); }
        // DJ: both hands really go to the players and the mixer
        if (m.dj && (b === B_['L Hand'] || b === B_['R Hand'])) {
          const lft = b === B_['L Hand'], s = lft ? 1 : -1, isH = n => /headphones/.test(n.name) && !lft ? 0 : 1, w = isH(first) * (m.prev ? 1 - mx : 1) + (m.prev ? isH(c) * mx : 0), U = e.p, Up = B[U].p, S = [0, 1, 2].map(a => pG[Up * 3 + a]), E0 = [0, 1, 2].map(a => pG[U * 3 + a]), W0 = [0, 1, 2].map(a => pG[j + a]);
          const sl = 2.6 + 1.7 * (lft ? 1 : .6), n = t / sl + (lft ? 3.3 : 0), n0 = Math.floor(n), z = smooth(.0, .24, n - n0), pk = q => DJH[Math.floor(h1(q * 1.7 + (lft ? 4 : 9)) * 5.99)], a = pk(n0 - 1), g = pk(n0), T_ = [0, 1, 2].map(q => a[q] + (g[q] - a[q]) * z); T_[0] *= s; T_[1] += .05 * Math.sin(Math.PI * z) + .006 * vn(t * 2.2 + s); T_[0] += .018 * vn(t * 1.1 + 7 * s); T_[2] += .018 * vn(t * .9 + 3 * s);
          const l1 = len(sub(E0, S)), l2 = len(sub(W0, E0)), K = limb(S, mix(W0, T_, w), l1, l2, mix(sub(E0, mix(S, W0, .5)), [s * .75, -.55, -.35], w)), z1 = K.hinge, put = (b_, x) => { const q = qaxes(x, crs(z1, x), z1), k = b_ * 4, d = qG[k] * q[0] + qG[k + 1] * q[1] + qG[k + 2] * q[2] + qG[k + 3] * q[3] < 0 ? -w : w; let r = [0, 1, 2, 3].map(a => qG[k + a] * (1 - w) + q[a] * d); const l = Math.hypot(...r); r.forEach((v, a) => qG[k + a] = v / l); };
          put(Up, nrm(sub(K.K, S))); put(U, nrm(sub(K.E, K.K))); for (let a = 0; a < 3; a++) { pG[U * 3 + a] = K.K[a]; pG[j + a] = K.E[a]; }
          const f = nrm([-s * .25, -.32, 1]), y = nrm(add([0, -1, 0], f, f[1])), q = qaxes(f, y, crs(f, y)), d = qG[i] * q[0] + qG[i + 1] * q[1] + qG[i + 2] * q[2] + qG[i + 3] * q[3] < 0 ? -w : w, r = [0, 1, 2, 3].map(a => qG[i + a] * (1 - w) + q[a] * d), l = Math.hypot(...r); r.forEach((v, a) => qG[i + a] = v / l);
        }
      }
      // keep the lower foot on the ground
      const fy = Math.min(pG[B_['L Foot'] * 3 + 1], pG[B_['R Foot'] * 3 + 1]), want = M_.foot - fy; m.yo += (want - m.yo) * (m.init ? 1 - Math.exp(-dt * 9) : 1); m.init = 1; const yo = m.yo + (m.lift || 0);
      const cp = Math.cos(m.rot), sp = Math.sin(m.rot), s = m.s; { const h = B_.Head * 3; (m.hd ||= [0, 0, 0])[0] = m.x + s * (cp * pG[h] + sp * pG[h + 2]); m.hd[1] = s * (pG[h + 1] + yo); m.hd[2] = m.z + s * (cp * pG[h + 2] - sp * pG[h]); } for (let b = 0; b < NB; b++) {
        const i = b * 4, x = qG[i], y = qG[i + 1], z = qG[i + 2], w = qG[i + 3], R0 = 1 - 2 * (y * y + z * z), R1 = 2 * (x * y - z * w), R2 = 2 * (x * z + y * w), R3 = 2 * (x * y + z * w), R4 = 1 - 2 * (x * x + z * z), R5 = 2 * (y * z - x * w), R6 = 2 * (x * z - y * w), R7 = 2 * (y * z + x * w), R8 = 1 - 2 * (x * x + y * y), I = B[b].i, k = (m.row * PW + b * 3) * 4;
        for (let q = 0; q < 4; q++) { const a = I[q], g = I[4 + q], h = I[8 + q]; let X = R0 * a + R1 * g + R2 * h, Y = R3 * a + R4 * g + R5 * h, Z = R6 * a + R7 * g + R8 * h; if (q === 3) { X += pG[b * 3]; Y += pG[b * 3 + 1] + yo; Z += pG[b * 3 + 2]; } poseData[k + q] = s * (cp * X + sp * Z) + (q === 3 ? m.x : 0); poseData[k + 4 + q] = s * Y; poseData[k + 8 + q] = s * (cp * Z - sp * X) + (q === 3 ? m.z : 0); }
      }
      face(m, M_, o, t, dt);
    }
    gl.activeTexture(gl.TEXTURE0 + 6); gl.bindTexture(gl.TEXTURE_2D, T.pose); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, PW, ROWS, gl.RGBA, gl.FLOAT, poseData);
  }
  const manBuf = {}; let heroBuf = null, heroCh = -1;            // the one figure in full detail, used up close
  function manMesh(bin, L, big) {
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao); vb(new Uint8Array(bin, L.v, L.n * 28)); at(0, 4, gl.SHORT, true, 28, 0); at(1, 4, gl.BYTE, true, 28, 8); at(2, 2, gl.UNSIGNED_SHORT, true, 28, 12); at(3, 4, gl.UNSIGNED_BYTE, false, 28, 16); at(4, 4, gl.UNSIGNED_BYTE, false, 28, 20); at(5, 4, gl.UNSIGNED_BYTE, true, 28, 24);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new (big ? Uint32Array : Uint16Array)(bin, L.i, L.c), gl.STATIC_DRAW); const inst = instAttr(8); gl.bindVertexArray(null); return { vao, n: L.c, h: L.h, l: L.l || 0, inst };
  }

  const STR = [], strIdx = {};
  function strandLoad({ meta, data }) {
    meta.forEach((m, i) => {
      if (!m.n) return; const per = Math.floor(2048 / m.k), h = Math.ceil(m.n / per), a = new Int16Array(per * m.k * h * 4); a.set(new Int16Array(data, m.o, m.n * m.k * 4));
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16I, per * m.k, h); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, per * m.k, h, gl.RGBA_INTEGER, gl.SHORT, a); for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST); for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE); STR[i] = { ...m, t };
      if (!strIdx[m.k]) strIdx[m.k] = 0; strIdx[m.k] = Math.max(strIdx[m.k], m.n);
    });
    for (const k in strIdx) { const K = +k, n = strIdx[k], q = (K - 1) * 6, ix = new Uint32Array(n * q); for (let s = 0, o = 0; s < n; s++) for (let j = 1; j < K; j++) { const a = s * 2 * K + j * 2; ix[o++] = a - 2; ix[o++] = a - 1; ix[o++] = a; ix[o++] = a - 1; ix[o++] = a + 1; ix[o++] = a; } const vao = gl.createVertexArray(); gl.bindVertexArray(vao); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ix, gl.STATIC_DRAW); const inst = instAttr(8); gl.bindVertexArray(null); strIdx[k] = { vao, inst, q }; }
  }

  // ---------------------------------------------------------------- loading
  const T = {}; let loaded = 0; const total = 26, step = () => onProgress(++loaded / total);
  const img = async n => { const r = await fetch(base + n); if (!r.ok) throw new Error(n + ' fehlt'); const b = await createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }); step(); return b; };
  const bin = async n => { const r = await fetch(base + n); if (!r.ok) throw new Error(n + ' fehlt'); const b = await r.arrayBuffer(), l = new DataView(b).getUint32(0, true), meta = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 4, l))); step(); return { meta, data: b.slice(4 + l) }; };
  const px = (im, x, y, s) => { const c = new OffscreenCanvas(s, s), q = c.getContext('2d', { willReadFrequently: false }); q.drawImage(im, x, y, s, s, 0, 0, s, s); return c; };
  const wrap = (t, mode) => { gl.texParameteri(t, gl.TEXTURE_WRAP_S, mode); gl.texParameteri(t, gl.TEXTURE_WRAP_T, mode); gl.texParameteri(t, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(t, gl.TEXTURE_MAG_FILTER, gl.LINEAR); if (aniso) gl.texParameterf(t, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 6); };
  async function arr(parts, S) {                                   // parts: [bitmap, x, y] – cut out of the sheets; alpha must survive, so no 2D canvas
    const t = gl.createTexture(), bm = await Promise.all(parts.map(([im, x, y]) => createImageBitmap(im, x, y, S, S, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })));
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.log2(S) + 1, gl.RGBA8, S, S, parts.length); bm.forEach((b, k) => { gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, k, S, S, 1, gl.RGBA, gl.UNSIGNED_BYTE, b); b.close(); });
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY); wrap(gl.TEXTURE_2D_ARRAY, gl.REPEAT); return t;
  }
  function flat(im, mode) { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im); gl.generateMipmap(gl.TEXTURE_2D); wrap(gl.TEXTURE_2D, mode); return t; }
  let statics = null, ready = false, dead = false;
  const loading = (async () => {
    const [leaf, sky, g1, g2, g3, n1, n2, n3, b1, b2, bn1, bn2, pr, prn, pb, ph, pa, pbn, phn, pbin, mbin, vbin, sbin] = await Promise.all([...['leaves', 'sky', 'ground1', 'ground2', 'ground3', 'ground1_n', 'ground2_n', 'ground3_n', 'bark1', 'bark2', 'bark1_n', 'bark2_n', 'props', 'props_n', 'people_body', 'people_head', 'people_hair', 'people_bodyn', 'people_headn'].map(n => img(n + '.webp')), bin('props.bin'), bin('people.bin'), bin('moves.bin'), bin('people_strands.bin')]);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    T.leaf = flat(leaf, gl.CLAMP_TO_EDGE); T.sky = flat(sky, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    T.g = await arr([[g1, 0, 0], [g2, 0, 0], [g3, 0, 0]], 1024); T.gn = await arr([[n1, 0, 0], [n2, 0, 0], [n3, 0, 0]], 1024);
    T.ui = flat(drawUI(), gl.CLAMP_TO_EDGE); const sheet = (im, w, n, S = 512) => Array.from({ length: n }, (_, k) => [im, k % w * S, (k / w | 0) * S]);
    T.mat = await arr([...sheet(pr, 4, 13), [b1, 0, 0], [b2, 0, 0]], 512); T.matn = await arr([...sheet(prn, 4, 13), [bn1, 0, 0], [bn2, 0, 0]], 512);
    T.man = await arr(sheet(pb, 4, 16, 1024), 1024); T.manh = await arr([...sheet(ph, 4, 16, 1024), ...sheet(pa, 4, 16, 1024)], 1024); T.mann = await arr([...sheet(pbn, 4, 16, 1024), ...sheet(phn, 4, 16, 1024)], 1024); { const h = await Promise.all(['hero_body', 'hero_bodyn', 'hero_head', 'hero_headn'].map(n => img(n + '.webp'))); T.hero = await arr(h.map(b => [b, 0, 0]), 2048); h.forEach(b => b.close()); }
    placeProps(pbin.meta, pbin.data); statics = up(st, 'solid'); st.v = st.i = null;
    men = mbin.meta; moves = vbin; men.forEach(m => { const b = vbin.meta.bones, f = m.b[b.indexOf('L Foot')].i; m.foot = -(f[3] * f[1] + f[7] * f[5] + f[11] * f[9]); }); men.forEach((m, k) => { manBuf[k] = (m.hero ? m.lod.slice(1) : m.lod).map(L => manMesh(mbin.data, L)); if (m.hero) { heroBuf = manMesh(mbin.data, m.lod[0], true); heroCh = k; } }); placeMen(); T.pose = tex2(PW, ROWS, gl.RGBA32F, gl.NEAREST);
    strandLoad(sbin);
    if (par) for (let k = 0; k < 400 && Object.values(P).some(o => !gl.getProgramParameter(o.p, par.COMPLETION_STATUS_KHR)); k++) await new Promise(r => setTimeout(r, 15));
    compiling.forEach(f => f());
    T.mask = tex2(1024, 1024, gl.RGBA8, gl.LINEAR, 8); { const f = fbo(T.mask); gl.viewport(0, 0, 1024, 1024); gl.disable(gl.DEPTH_TEST); G.uRoom = [...SCENE_ROOM.c, SCENE_ROOM.rx, SCENE_ROOM.rz]; use(P.mask); gl.bindVertexArray(empty); full(); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(f); gl.bindTexture(gl.TEXTURE_2D, T.mask); gl.generateMipmap(gl.TEXTURE_2D); }
    shadowDirty = true; ready = true;
  })();

  // ---------------------------------------------------------------- render targets
  const tex2 = (w, h, f, filt, mips) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, mips || 1, f, w, h); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : filt); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filt); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t; };
  const fbo = (c, d) => { const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); if (c) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, c, 0); if (d) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, d, 0); return f; };
  let RT = null;
  function targets(w, h) {
    if (RT && RT.w === w && RT.h === h) return; freeTargets(); const t = [], f = [], rb = [], X = (...a) => { const q = tex2(...a); t.push(q); return q; }, Y = (...a) => { const q = fbo(...a); f.push(q); return q; };
    const o = RT = { w, h, t, f, rb }; o.ms = gl.createFramebuffer(); f.push(o.ms); gl.bindFramebuffer(gl.FRAMEBUFFER, o.ms);
    for (const [fmt, a] of [[gl.RGBA16F, gl.COLOR_ATTACHMENT0], [gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]]) { const r = gl.createRenderbuffer(); rb.push(r); gl.bindRenderbuffer(gl.RENDERBUFFER, r); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, MS, fmt, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, a, gl.RENDERBUFFER, r); }
    o.col = X(w, h, gl.RGBA16F, gl.LINEAR); o.dep = X(w, h, gl.DEPTH_COMPONENT24, gl.NEAREST); o.res = Y(o.col, o.dep);
    const hw = Math.max(4, Math.min(720, w >> 1)), hh = Math.max(4, Math.round(hw * h / w)); o.hz = X(hw, hh, gl.RGBA16F, gl.LINEAR); o.hzF = Y(o.hz); o.hb = X(hw, hh, gl.RGBA16F, gl.LINEAR); o.hbF = Y(o.hb); o.hs = [hw, hh];
    o.rs = [Math.max(8, Math.round(w * .33)), Math.max(8, Math.round(h * .33))]; o.refl = X(...o.rs, gl.RGBA16F, gl.LINEAR, 6); o.rd = X(...o.rs, gl.DEPTH_COMPONENT24, gl.NEAREST); o.reflF = Y(o.refl, o.rd);
    o.bl = []; let bw = w >> 1, bh = h >> 1; for (let k = 0; k < 6 && Math.min(bw, bh) > 6; k++) { const q = X(bw, bh, gl.RGBA16F, gl.LINEAR); o.bl.push({ t: q, f: Y(q), w: bw, h: bh }); bw >>= 1; bh >>= 1; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  function freeTargets() { if (!RT) return; RT.t.forEach(x => gl.deleteTexture(x)); RT.f.forEach(x => gl.deleteFramebuffer(x)); RT.rb.forEach(x => gl.deleteRenderbuffer(x)); RT = null; }
  const shS = gl.createTexture(), shR = gl.createFramebuffer(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, shS); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.DEPTH_COMPONENT24, SH, SH, 6); let shTurn = 0;
  const shT = gl.createTexture(), shF = gl.createFramebuffer(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, shT); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.DEPTH_COMPONENT24, SH, SH, 6);
  for (const [a, b] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, a, b);

  // ---------------------------------------------------------------- lamps of the active setup
  let rig = [], lamps = null, shadowDirty = true, LM = new Float32Array(96), rA = new Float32Array(18), rB = new Float32Array(18), rD = new Float32Array(18), lampBlobs = [];
  function setRig(slots) {
    rig = slots.slice(0, 6); const m = new Mesh(); lampBlobs = [];
    rig.forEach((t, i) => {
      const ax = nrm(sub(t.b, t.a)), L = len(sub(t.b, t.a)), r = t.r, end = .028;
      m.set([1, 1, 1], .4, -1, 10 + i); { const p0 = add(t.a, ax, end), p1 = add(t.b, ax, -end), o = m.n; m.tube([p0, p1], r, 24); for (let k = o; k < m.n; k++) m.v[k * 14 + 6] = k - o < 25 ? .02 : .98; }
      m.set([.03, .03, .032], .38); m.tube([t.a, add(t.a, ax, end + .002)], r * 1.06, 20, { caps: true }); m.tube([add(t.b, ax, -end - .002), t.b], r * 1.06, 20, { caps: true });
      if (t.stand === 1) {
        const c = mix(t.a, t.b, .5), ft = [c[0], 0, c[2] - .05], bk = add(c, t.dir, -(r + .012)); m.set([.035, .035, .038], .35); m.tube([[ft[0], .32, ft[2]], [ft[0], .95, ft[2]]], .017, 10, { caps: true }); m.tube([[ft[0], .95, ft[2]], [ft[0], c[1] - .07, ft[2]]], .012, 10, { caps: true }); m.tube([[ft[0], c[1] - .075, ft[2]], bk], .01, 8, { caps: true });
        m.set([.05, .05, .055], .5).tube([[ft[0], .92, ft[2]], [ft[0], .98, ft[2]]], .024, 12, { caps: true }); m.box(add(c, t.dir, -.004), [.02, r * 1.25, r * 1.1], { bev: .003 });
        m.set([.035, .035, .038], .35); for (let k = 0; k < 3; k++) { const a = k * 2.094 + .52, e = [ft[0] + Math.cos(a) * .42, .012, ft[2] - Math.sin(a) * .42 * .9]; m.tube([[ft[0], .62, ft[2]], e], .009, 8, { caps: true }); m.tube([[ft[0], .3, ft[2]], mix([ft[0], .62, ft[2]], e, .55)], .006, 6); m.set([.02, .02, .02], .8).box(e, [.02, .012, .02], {}); m.set([.035, .035, .038], .35); }
        lampBlobs.push([ft[0], ft[2], .35, .45]);
      } else if (t.stand === 0) { for (const [e, s] of [[t.a, 1], [t.b, -1]]) { const p = add(e, ax, s * .05), y = [p[0], p[1] + .3, p[2]]; m.set([.3, .3, .32], .35).tube([[p[0], p[1] + r, p[2]], y], .0035, 5); m.set([.04, .04, .045], .5).tube([add(p, ax, -.012), add(p, ax, .012)], r * 1.18, 16, { caps: true }); m.set([.35, .35, .37], .3).box(y, [.008, .016, .008], { bev: .002 }); } }
      else { const e = t.a[1] > t.b[1] ? t.a : t.b; m.set([.045, .045, .05], .45).box(e, [.03, .03, .03], { bev: .006 }); }
      rA.set(t.a, i * 3); rB.set(t.b, i * 3); rD.set(t.dir, i * 3);
      const c = add(mix(t.a, t.b, .5), t.dir, .01), f = t.dir, u0 = Math.abs(ax[1]) > .9 ? [1, 0, 0] : ax, rr = nrm(crs(f, u0)), uu = crs(rr, f), k = 1 / Math.tan(74 * Math.PI / 180); LM.set(mul(persp(k, k, .12, 26), look(c, rr, uu, f)), i * 16);
    });
    if (lamps) { gl.deleteVertexArray(lamps.vao); gl.deleteBuffer(lamps.buf); gl.deleteBuffer(lamps.ib); } lamps = m.i.length ? up(m, 'solid') : null; shadowDirty = true;
  }

  // ---------------------------------------------------------------- drawing
  const G = {};                                                    // uniforms shared by all programs this frame
  const setters = { uVP: 'uniformMatrix4fv', uLM: 'uniformMatrix4fv', uA: '3fv', uB: '3fv', uDir: '3fv', uCol: '3fv', uCol2: '3fv', uPix: '2fv', uEye: '3fv', uMoon: '3fv', uMoonF: '3fv', uMoonC: '3fv', uSkyC: '3fv', uGndC: '3fv', uFog: '3fv', uF: '3fv', uR: '3fv', uU: '3fv', uRes: '2fv', uRoom: '4fv', uEyeL: '4fv', uHC: '3fv', uEyeR: '4fv', uPx: '2fv', uHp: '2fv', uSrc: '2fv', uFireP: '3fv', uFireC: '3fv', uAmbL: '3fv', uJ: '3fv', uN: '1i' };
  const unitOf = { uSh: 0, uMat: 1, uMatN: 2, uG: 1, uGN: 2, uMan: 1, uManN: 2, uManH: 7, uUI: 8, uHero: 9, uStr: 10, uLeaf: 3, uRefl: 4, uMask: 5, uPose: 6, uSky: 3, uDepth: 4, uS: 3, uHz: 4, uBl: 5 };
  function use(o, extra) {
    gl.useProgram(o.p); for (const k in o.u) { const l = o.u[k]; if (k in unitOf) { gl.uniform1i(l, unitOf[k]); continue; } const v = extra && k in extra ? extra[k] : G[k]; if (v === undefined) continue; const s = setters[k]; if (!s) gl.uniform1f(l, v); else if (s[0] === 'u') gl[s](l, false, v); else gl['uniform' + s](l, v); }
  }
  const bind = (u, t, a) => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(a ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D, t); };
  const full = () => gl.drawArrays(gl.TRIANGLES, 0, 3), empty = gl.createVertexArray();
  const blobV = gl.createVertexArray(); gl.bindVertexArray(blobV); const blobB = instAttr(8); gl.bindVertexArray(null);
  function drawInst(g, data, n, stride = 8) { if (!n) return; gl.bindVertexArray(g.vao); gl.bindBuffer(gl.ARRAY_BUFFER, g.inst); gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, n * stride), gl.DYNAMIC_DRAW); gl.drawElementsInstanced(gl.TRIANGLES, g.n, g.type || gl.UNSIGNED_INT, 0, n); }
  const scratch = new Float32Array(8 * 4400), mScr = new Float32Array(8 * 128); let vis = {};
  function pick(list, test, sort) { let q = list.filter(test); if (sort) q = q.map(t => [sort(t), t]).sort((a, b) => a[0] - b[0]).map(t => t[1]); const d = new Float32Array(q.length * 8); q.forEach((t, k) => d.set(t, k * 8)); return { d, n: q.length }; }
  function frustum(vp) { const p = []; for (const [a, s] of [[0, 1], [0, -1], [1, 1], [1, -1]]) { const q = [0, 1, 2, 3].map(k => vp[k * 4 + 3] + s * vp[k * 4 + a]), l = Math.hypot(q[0], q[1], q[2]); p.push(q.map(v => v / l)); } return (x, y, z, r) => p.every(q => q[0] * x + q[1] * y + q[2] * z + q[3] > -r); }
  function cull(vp, eye) {
    const inF = frustum(vp), o = {}; for (const k in kinds) { const K = kinds[k], small = !K.t; const T_ = t => inF(t[0], t[1] + K.cy * t[3], t[2], K.r * t[3]) && (!small || (t[0] - eye[0]) ** 2 + (t[2] - eye[2]) ** 2 < (k === 'grass' ? 200 : 600)), D = t => (t[0] - eye[0]) ** 2 + (t[2] - eye[2]) ** 2; o[k] = pick(K.list, T_, D); if (K.lf) { let n = 0; while (n < o[k].n && (o[k].d[n * 8] - eye[0]) ** 2 + (o[k].d[n * 8 + 2] - eye[2]) ** 2 < 170) n++; o[k].near = n; } } return o;
  }
  function drawMen(prog, list, lod, extra, hair = 0) {                 // hair: 0 = all, 1 = without hair, 2 = only hair (it comes last in every mesh)
    if (!list.length) return; use(prog, extra); const by = {}; for (const m of list) { const l = lod(m); if (l < 0) continue; (by[m.ch * 3 + l] ||= []).push(m); }
    for (const k in by) { const ch = k / 3 | 0, g = manBuf[ch][k % 3], L = by[k]; L.forEach((m, i) => mScr.set([m.row, m.sd, m.item, men[m.ch].tx, ...m.tint, m.wear], i * 8)); gl.bindVertexArray(g.vao); gl.bindBuffer(gl.ARRAY_BUFFER, g.inst); gl.bufferData(gl.ARRAY_BUFFER, mScr.subarray(0, L.length * 8), gl.DYNAMIC_DRAW); const c = hair === 1 ? g.n - g.h : hair === 2 ? g.h : hair === 3 ? g.l : g.n; if (c) gl.drawElementsInstanced(gl.TRIANGLES, c, gl.UNSIGNED_SHORT, hair === 2 ? (g.n - g.h) * 2 : hair === 3 ? (g.n - g.l) * 2 : 0, L.length); }
  }
  const HAIR_D = 4.2;
  let youAreDj = false; const crowdNow = on => dbg.solo ? dbg.solo : on ? youAreDj ? folk.filter(m => !m.dj) : folk : youAreDj ? [] : folk.filter(m => m.dj);
  function manShadows(crowd, all) {
    const L = crowdNow(crowd), n = rig.length; if (!n) return; gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, SH, SH); gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.CULL_FACE); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.6, 2); bind(0, null, true); let lit = 0;
    for (let q = 0; q < n && (all || lit < 2); q++) {
      const i = shTurn++ % n; if (!all && Math.max(G.uCol[i * 3], G.uCol[i * 3 + 1], G.uCol[i * 3 + 2], G.uCol2[i * 3], G.uCol2[i * 3 + 1], G.uCol2[i * 3 + 2]) < .02) continue; lit++;
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, shR); gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.DEPTH_ATTACHMENT, shS, 0, i); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, shF); gl.framebufferTextureLayer(gl.DRAW_FRAMEBUFFER, gl.DEPTH_ATTACHMENT, shT, 0, i); gl.drawBuffers([gl.NONE]);
      gl.blitFramebuffer(0, 0, SH, SH, 0, 0, SH, SH, gl.DEPTH_BUFFER_BIT, gl.NEAREST); const vp = LM.slice(i * 16, i * 16 + 16), F_ = frustum(vp); drawMen(P.manD, L, m => F_(m.x, .9, m.z, 1.2) ? 2 : -1, { uVP: vp, uT: 0 });
    }
    gl.disable(gl.POLYGON_OFFSET_FILL); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  function shadows() {
    gl.bindFramebuffer(gl.FRAMEBUFFER, shF); gl.viewport(0, 0, SH, SH); gl.colorMask(false, false, false, false); gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.CULL_FACE); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.6, 2); bind(3, T.leaf); bind(0, null, true);
    rig.forEach((t, i) => {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, shS, 0, i); gl.drawBuffers([gl.NONE]); gl.clear(gl.DEPTH_BUFFER_BIT); const vp = LM.slice(i * 16, i * 16 + 16), c = mix(t.a, t.b, .5), near = q => (q[0] - c[0]) ** 2 + (q[2] - c[2]) ** 2 < 190, E = { uVP: vp, uT: 0 };
      use(P.solidD, E); gl.bindVertexArray(statics.vao); gl.drawElements(gl.TRIANGLES, statics.n, gl.UNSIGNED_INT, 0);
      for (const k in kinds) { if (k === 'grass' || k === 'fern') continue; const K = kinds[k], s = pick(K.list, near); if (K.t) { use(P.trunkD, E); drawInst(K.t, s.d, s.n); } use(P.leafD, E); drawInst(K.lf || K.l, s.d, s.n); }
    });
    gl.disable(gl.POLYGON_OFFSET_FILL); gl.colorMask(true, true, true, true); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  function world(E, list, crowd, mirror) {
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.depthFunc(gl.LEQUAL); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); bind(0, shT, true);
    const a2c = !mirror && MS > 1; E.uA2C = a2c ? 1 : 0;
    const lodOf = m => { const d = Math.hypot(m.x - E.uEye[0], m.z - E.uEye[2]), h = Math.hypot(d, 1 - Math.abs(E.uEye[1])); if (E.walk || dbg.fix ? d < .2 : h < (m.sit ? .5 : .85) && !m.dj) return -1; if (!E.inF(m.x, .9 * (mirror ? 1 : 1), m.z, 1.4)) return -1; return mirror ? 2 : d > E.lodD ? 1 : 0; };
    bind(1, T.man, true); bind(2, T.mann, true); bind(7, T.manh, true); if (!dbg.men) {
      const near = m => m.ch === heroCh && !mirror && !dbg.nohero && Math.hypot(m.x - E.uEye[0], m.z - E.uEye[2]) < Math.min(E.lodD * 1.15, 3.1) && lodOf(m) >= 0, star = crowd.find(near), all = crowd; if (star) crowd = crowd.filter(m => m !== star);
      const dist = m => Math.hypot(m.x - E.uEye[0], m.z - E.uEye[2]), fine = mirror || dbg.nostr ? [] : crowd.filter(m => STR[men[m.ch].tx] && dist(m) < Math.min(E.lodD, HAIR_D) && lodOf(m) === 0).sort((a, b) => dist(a) - dist(b)).slice(0, 6), rest = fine.length ? crowd.filter(m => !fine.includes(m)) : crowd;
      // depth first: of everything that people hide of each other nothing is painted
      if (!mirror && !dbg.nopre) { gl.colorMask(false, false, false, false); const pre = q => q.filter(m => men[m.ch].tx !== 2); drawMen(P.manD, pre(fine), lodOf, E, 1); drawMen(P.manD, pre(rest), lodOf, E, 1); gl.colorMask(true, true, true, true); }
      drawMen(P.manN, fine, lodOf, E, 1); drawMen(P.man, rest, lodOf, E, 1);
      if (a2c) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);      // thin hairs cover a part of a pixel, they do not flicker as dots
      for (const m of fine) {
        const S = STR[men[m.ch].tx], g = strIdx[S.k], part = Math.min(1, Math.max(.24, 1.15 / dist(m)) ** 1.25); bind(10, S.t); use(P.str, { ...E, uPxW: 1 / ((E.lens || F) * (RT ? RT.h : 1000)), uStrK: S.k, uHC: S.c, uShort: S.short, uHairW: part ** -.75 }); mScr.set([m.row, m.sd, 0, 0, 0, 0, 0, 0], 0); gl.bindVertexArray(g.vao); gl.bindBuffer(gl.ARRAY_BUFFER, g.inst); gl.bufferData(gl.ARRAY_BUFFER, mScr.subarray(0, 8), gl.DYNAMIC_DRAW); gl.drawElementsInstanced(gl.TRIANGLES, Math.floor(S.n * part) * g.q, gl.UNSIGNED_INT, 0, 1);
      }
      gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
      if (star) {
        const h = men[heroCh].hero; bind(9, T.hero, true); use(P.hero, { ...E, uPxW: 1 / ((E.lens || F) * (RT ? RT.h : 1000)), uEyeL: h[0], uEyeR: h[1], uHairW: 1 }); mScr.set([star.row, star.sd, star.item, men[heroCh].tx, ...star.tint, star.wear], 0); gl.bindVertexArray(heroBuf.vao); gl.bindBuffer(gl.ARRAY_BUFFER, heroBuf.inst); gl.bufferData(gl.ARRAY_BUFFER, mScr.subarray(0, 8), gl.DYNAMIC_DRAW); if (a2c) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE); 
        const L = men[heroCh].lod[0], far = Math.hypot(star.x - E.uEye[0], star.z - E.uEye[2]), part = Math.min(1, Math.max(.3, 1.25 / far)) ** 1.4, tail = L.s + L.sc - 13200, head = Math.floor((tail - L.s) * part / 6) * 6, D = (a, b) => gl.drawElementsInstanced(gl.TRIANGLES, b - a, gl.UNSIGNED_INT, a * 4, 1);      // the hair lies in random order: further away fewer, slightly wider strands cover the same
        D(0, L.s); D(tail, far > 2.2 ? L.s + L.sc : heroBuf.n); gl.uniform1f(P.hero.u.uHairW, part ** -.7); D(L.s, L.s + head); gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE); }      // after the others: what they cover costs nothing
      if (a2c) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE); drawMen(P.hair, rest, lodOf, E, 2); drawMen(P.hair, fine, lodOf, E, 3); gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE); crowd = all; }
    if (dbg.solo) return;                                            // workshop: one person alone in plain light
    bind(1, T.mat, true); bind(2, T.matn, true); bind(8, T.ui); use(P.solid, E); if (lamps) { gl.bindVertexArray(lamps.vao); gl.drawElements(gl.TRIANGLES, lamps.n, gl.UNSIGNED_INT, 0); } gl.bindVertexArray(statics.vao); gl.drawElements(gl.TRIANGLES, statics.n, gl.UNSIGNED_INT, 0);
    use(E.cut ? P.trunkC : P.trunk, E); for (const k in kinds) if (kinds[k].t && !dbg.trunk) drawInst(kinds[k].t, list[k].d, list[k].n);
    if (!mirror) {
      bind(1, T.g, true); bind(2, T.gn, true); bind(4, RT.refl); bind(5, T.mask); use(P.ground, E); gl.bindVertexArray(gm.vao); if (!dbg.ground) gl.drawElements(gl.TRIANGLES, gm.n, gl.UNSIGNED_INT, 0);
      const B = [...blobs, ...lampBlobs, ...crowd.map(m => [m.x, m.z, .46, .8])], d = new Float32Array(B.flatMap(b => [...b, ground(b[0], b[1]), 0, 0, 0])); use(P.blob, E); gl.bindVertexArray(blobV); gl.bindBuffer(gl.ARRAY_BUFFER, blobB); gl.bufferData(gl.ARRAY_BUFFER, d, gl.DYNAMIC_DRAW); gl.enable(gl.BLEND); gl.blendFunc(gl.ZERO, gl.SRC_COLOR); gl.depthMask(false); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, B.length); gl.disable(gl.BLEND); gl.depthMask(true);
    }
    bind(3, T.leaf); if (a2c) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE); use(P.leaf, E); for (const k in kinds) { if (dbg.leaf || mirror && (k === 'grass' || k === 'fern')) continue; const q = list[k]; if (q.near == null) drawInst(kinds[k].l, q.d, q.n); else { const n = mirror ? 0 : q.near; drawInst(kinds[k].l, q.d, n); drawInst(kinds[k].lf, q.d.subarray(n * 8), q.n - n); } } gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    bind(3, T.sky); gl.depthMask(false); use(P.sky, E); gl.bindVertexArray(empty); full(); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); use(P.fire, E); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.disable(gl.BLEND); gl.depthMask(true);
  }
  // the resolution follows the GPU: if a frame takes too long the picture gets a little coarser instead of stuttering
  const dbg = {}; let scale = 1, gpu = 0, queries = [], lastT = 0, slow = 0, crowdWas = null, camKey = '', since = 0;
  function pollTimer() { while (queries.length && gl.getQueryParameter(queries[0], gl.QUERY_RESULT_AVAILABLE)) { const q = queries.shift(); if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) { const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6; gpu += (ms - gpu) * (gpu ? .12 : 1); } gl.deleteQuery(q); } }
  let step60 = 1 / 60, back60 = 40, slowT = 0, eye = 1, frames = 0, due = 0, miss = 0, okFor = 0, roofT = -1e9, holdT = -1e9;
  function adapt(t) {
    // Fewer pixels only when frames really drop, and only if that helps: when another program slows the Mac down, the picture stays sharp.
    const dt = t - lastT; lastT = t; if (timer) pollTimer(); if (dt > .25 || dbg.fix) { miss = 0; return; }
    if (++since < 60) { miss = 0; return; }
    const half = step60 > .02, bad = dt > step60 + .0048; miss += ((bad ? 1 : 0) - miss) * (half ? .08 : .04); okFor = bad ? Math.max(0, okFor - 20) : okFor + 1; let s = scale;
    if (!half && dbg.cap30) { step60 = 1 / 30; s = 1; slowT = t; }
    else if (!half) {
      // first a little less resolution; if that is not enough, an even 30 pictures per second instead of an uneven 60
      if (miss > .14) { if (scale > .86) { s = .85; roofT = t; } else { step60 = 1 / 30; s = 1; slowT = t; back60 = t - holdT < 90 ? Math.min(600, back60 * 3) : 40; } }
      else if (scale < 1 && okFor > 400 && t - roofT > 45 && (!timer || gpu < 11)) s = 1;
    } else {
      if ((miss > .06 || timer && gpu > 25.5 && since > 90) && scale > .72) s = Math.max(.7, scale * .88);
      else if (!dbg.cap30 && t - slowT > back60 && okFor > 150 && (!timer || gpu < 15)) { step60 = 1 / 60; s = .85; roofT = holdT = t; }      // try 60 again now and then
    }
    if (Math.abs(s - scale) > .01 || half !== step60 > .02) { scale = s; since = 0; miss = 0; okFor = 0; gpu = 0; }
  }
  function render(o) {
    if (!ready || dead || gl.isContextLost()) return false; const cw = canvas.width, ch = canvas.height; if (cw < 8 || ch < 8) return false; if (o.t < due - .005 && o.t >= lastT) return true; frames++; due = o.t + step60;        // a steady 60 (or 30) pictures per second, also on a 120 Hz screen
    adapt(o.t); const base = Math.min(1, Math.sqrt(2.5e6 / (cw * ch))) * scale, w = Math.max(16, Math.round(cw * base) & ~1), h = Math.max(16, Math.round(ch * base) & ~1); targets(w, h);
    let q = null; if (timer && queries.length < 4) { q = gl.createQuery(); gl.beginQuery(timer.TIME_ELAPSED_EXT, q); }
    const asp = w / h, N = .08, Fz = 420, fo = o.lens || F, PR = persp(2 * fo, 2 * fo / asp, N, Fz), VP = mul(PR, look(o.pos, o.r, o.up, o.f)); const MI = new Float32Array([1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), VPm = mul(VP, MI);
    { let L_ = 0; rig.forEach((q, i) => { const c = mix(q.a, q.b, .5), d2 = (c[0] - o.pos[0]) ** 2 + (c[1] - o.pos[1]) ** 2 + (c[2] - o.pos[2]) ** 2; L_ += Math.max(o.colA[i * 3], o.colA[i * 3 + 1], o.colA[i * 3 + 2]) * 8 / (d2 + .8); }); const to = Math.max(.42, 1 / (1 + .075 * L_)); eye += (to - eye) * (to < eye ? .12 : .03); }
    { const a = [0, 0, 0]; for (let i = 0; i < rig.length; i++) for (let k = 0; k < 3; k++) a[k] += (o.colA[i * 3 + k] + o.colB[i * 3 + k]) * .5 * (o.gain || 8); G.uAmbL = a.map(v => v * .011); }
    Object.assign(G, { uN: rig.length, uA: rA, uB: rB, uDir: rD, uCol: o.colA.map(v => v * (o.gain || 8)), uCol2: o.colB.map(v => v * (o.gain || 8)), uPix: o.pix, uLM: LM, uMoon: nrm([-.62, .55, -.62]), uMoonF: nrm([-.62, .12, -.62]), uMoonC: [.052, .080, .108], uSkyC: [.010, .016, .023], uGndC: [.0025, .0035, .004], uFog: [.0058, .0100, .0140], uFogD: .032 - .017 * Math.min(1, Math.max(0, (o.pos[1] - 4) / 8)), uT: o.t % 3600, uBeat: o.beat, uBounce: o.bounce, uHands: o.hands, uRes: [w, h], uRoom: [...SCENE_ROOM.c, SCENE_ROOM.rx, SCENE_ROOM.rz], uReflOn: 1, uCut: o.roof || 0, uF: o.f, uR: o.r.map(v => v * F / fo), uU: o.up.map(v => v * F / fo), uAsp: asp, uSkyRot: .5895 - Math.atan2(-.62, .62) / 6.2831853, uFlip: 1, uNear: N, uFar: Fz, uFireP: [FIRE[0], 1.12, FIRE[1]], uFireC: (() => { const t = o.t, k = .8 + .1 * Math.sin(t * 9.1) + .08 * Math.sin(t * 14.7 + 1.3) + .07 * Math.sin(t * 23.3 + 2.1) + .08 * Math.sin(t * 3.7); return [1.05 * k, .40 * k, .10 * k]; })(), uHaze: o.haze, uExp: 1.9 * eye });
    if (dbg.solo) Object.assign(G, { uSkyC: [.30, .31, .33], uGndC: [.10, .10, .10], uFogD: 0, uMoonC: [.35, .35, .35], uExp: 1.5, uHaze: 0, uAmbL: [0, 0, 0] });
    youAreDj = !!o.walk; if (dbg.men !== 2) posePeople(o); bind(6, T.pose);
    if (shadowDirty || crowdWas !== o.crowd + 2 * youAreDj) { if (shadowDirty) shadows(); manShadows(o.crowd, true); shadowDirty = false; crowdWas = o.crowd + 2 * youAreDj; } else if (!dbg.sh && frames & 1) manShadows(o.crowd, false);      // shadows of people and the mirror image take turns
    const key = [...o.pos, ...o.f].map(v => v.toFixed(2)).join() + asp.toFixed(2); const moved = key !== camKey || !RT.reflOk; if (moved) { camKey = key; vis = cull(VP, o.pos); vis.m = cull(VPm, o.pos); }
    const crowd = crowdNow(o.crowd).map(m => [(m.x - o.pos[0]) ** 2 + (m.z - o.pos[2]) ** 2, m]).sort((a, b) => a[0] - b[0]).map(a => a[1]), E = { uVP: VP, uEye: o.pos, inF: frustum(VP), cut: o.roof > .01, lodD: canvas.width > 1500 ? 4.1 : 3, lens: fo, walk: !!o.walk }, Em = { uVP: VPm, uEye: [o.pos[0], -o.pos[1], o.pos[2]], inF: frustum(VPm), uFlip: 1, lodD: 0, uF: [o.f[0], o.f[1], o.f[2]] };
    gl.clearColor(...(dbg.solo ? [.16, .17, .18] : [0, 0, 0]), 1);
    // 1 · mirror image for the puddles
    if (!dbg.refl && (moved || !(frames & 1))) { RT.reflOk = true; gl.bindFramebuffer(gl.FRAMEBUFFER, RT.reflF); gl.viewport(0, 0, ...RT.rs); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); Em.uFlip = -1; bind(4, null); world(Em, vis.m, crowd, true); bind(4, RT.refl); gl.generateMipmap(gl.TEXTURE_2D); } bind(4, RT.refl);
    // 2 · the scene, multisampled
    gl.bindFramebuffer(gl.FRAMEBUFFER, RT.ms); gl.viewport(0, 0, w, h); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); world(E, vis, crowd, false);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, RT.ms); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, RT.res); gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST); gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
    // 3 · haze, 4 · bloom, 5 · picture
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.bindVertexArray(empty); gl.bindFramebuffer(gl.FRAMEBUFFER, RT.hzF); gl.viewport(0, 0, ...RT.hs); bind(4, RT.dep); bind(0, shT, true); use(P.haze, { uEye: o.pos }); if (!dbg.haze) full(); gl.bindFramebuffer(gl.FRAMEBUFFER, RT.hbF); bind(3, RT.hz); use(P.box, { uPx: [1 / RT.hs[0], 1 / RT.hs[1]] }); full();
    let src = RT.col, sw = w, sh = h; RT.bl.forEach((b, k) => { gl.bindFramebuffer(gl.FRAMEBUFFER, b.f); gl.viewport(0, 0, b.w, b.h); bind(3, src); use(P.down, { uPx: [1 / sw, 1 / sh], uFirst: k ? 0 : 1 }); full(); src = b.t; sw = b.w; sh = b.h; });
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); for (let k = RT.bl.length - 1; k > 0; k--) { const a = RT.bl[k], b = RT.bl[k - 1]; gl.bindFramebuffer(gl.FRAMEBUFFER, b.f); gl.viewport(0, 0, b.w, b.h); bind(3, a.t); use(P.up, { uPx: [1 / a.w, 1 / a.h] }); full(); } gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, cw, ch); bind(3, RT.col); bind(4, RT.hb); bind(5, RT.bl[0]?.t || RT.hz); use(P.out, { uSrc: [w, h], uRes: [cw, ch] }); full(); gl.depthMask(true); gl.bindVertexArray(null); bind(4, null); bind(3, null); bind(5, null);
    if (q) { gl.endQuery(timer.TIME_ELAPSED_EXT); queries.push(q); } return true;
  }
  canvas.addEventListener('webglcontextlost', () => { dead = true; });
  return { loading, setRig, render, jointOf, walkStep, outOf, solid, get bumps() { const b = bumps; bumps = []; return b; }, ground: (x, z) => ground(x, z), roomE, due: t => !ready || dead || t >= due - .005 || t < lastT, setRate: n => { step60 = 1 / n; since = 0; slowT = lastT; }, get ready() { return ready && !dead; }, get dead() { return dead; }, stats: () => ({ frames, rate: Math.round(1 / step60), gpu: +gpu.toFixed(2), scale: +scale.toFixed(2), miss: +miss.toFixed(2), size: RT ? [RT.w, RT.h] : null, ms: MS, timer: !!timer }), free: freeTargets, gl, dbg, get folk() { return folk; }, headOf, get men() { return men; }, setScale: v => { scale = v; gpu = 0; }, resetGpu: () => { gpu = 0; } };
}
