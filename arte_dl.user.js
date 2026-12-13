
// ==UserScript==
// @name         ARTE – Téléchargement HLS MP4
// @namespace    local.arte.hls
// @version      2.0.0
// @description  Détecte le HLS ARTE et remuxe les pistes CMAF non chiffrées en MP4 standard.
// @match        https://www.arte.tv/*
// @match        https://arte.tv/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @connect      arte.tv
// @connect      akamaized.net
// @connect      akamaihd.net
// @run-at       document-start
// @noframes
// ==/UserScript==

(() => {
  'use strict';
  const fail = s => { throw new Error(s); };
  const assert = (v, s) => { if (!v) fail(s); };
  const abs = (u, base) => new URL(u, base).href;
  const str = (b, p, n) => String.fromCharCode(...b.subarray(p,p+n));
  const dv = b => new DataView(b.buffer,b.byteOffset,b.byteLength);
  const u32 = (b,p) => dv(b).getUint32(p);
  const set32 = (b,p,v) => dv(b).setUint32(p,v);

  const join = parts => {
    const out = new Uint8Array(parts.reduce((n,x)=>n+x.length,0));
    let p=0;
    for(const x of parts){
      out.set(x,p);
      p+=x.length;
    }
    return out;
  };

  const box = (type, parts) => {
    const body=join(parts), h=new Uint8Array(8);
    set32(h,0,body.length+8);
    h.set([...type].map(x=>x.charCodeAt(0)),4);
    return join([h,body]);
  };

  function boxes(b, start=0, end=b.length) {
    const result=[];
    for(let p=start;p<end;) {
      assert(p+8<=end,'MP4 : en-tête incomplet');
      let size=u32(b,p), h=8;
      const type=str(b,p+4,4);

      if(size===1){
        assert(p+16<=end,'MP4 : taille invalide');
        size=Number(dv(b).getBigUint64(p+8));
        h=16;
      }

      if(size===0)size=end-p;

      assert(Number.isSafeInteger(size)
        &&size>=h&&p+size<=end,
        'MP4 : taille de boîte invalide ('+type+')');

      result.push({type,p,h,end:p+size});
      p+=size;
    }
    return result;
  }

  const children=(b,x)=>boxes(b,x.p+x.h,x.end);
  const raw=(b,x)=>b.slice(x.p,x.end);

  const one=(xs,t)=>{
    const a=xs.filter(x=>x.type===t);
    assert(a.length===1,
      'MP4 : boîte '+t+' manquante ou multiple');
    return a[0];
  };

  const flags=(b,x)=>u32(b,x.p+x.h)&0xffffff;

  // REMUXAGE ISO BMFF CLASSIQUE
  // Aucune modification du bitstream AAC/HEVC.

  const i32=(b,p)=>dv(b).getInt32(p);
  const u64=(b,p)=>Number(dv(b).getBigUint64(p));

  const put64=(b,p,v)=>{
    assert(Number.isSafeInteger(v)&&v>=0,
      'Entier MP4 invalide');
    dv(b).setBigUint64(p,BigInt(v));
  };

  const words=(xs)=>{
    const b=new Uint8Array(xs.length*4);
    xs.forEach((v,i)=>{
      assert(Number.isInteger(v)
        &&v>=-2147483648&&v<=4294967295,
        'Valeur MP4 hors limites');
      set32(b,i*4,v);
    });
    return b;
  };

  const full=(name,ver,parts)=>
    box(name,[words([ver*0x1000000]),...parts]);

  const pbody=x=>x.p+x.h;

  function readTrack(b,kind) {
    const top=boxes(b),
      moov=one(top,'moov'),
      ftyp=one(top,'ftyp'),
      ch=children(b,moov);

    const trak=one(ch,'trak'),
      mvhd=one(ch,'mvhd'),
      tc=children(b,trak),
      tkhd=one(tc,'tkhd');

    const mdia=one(tc,'mdia'),
      mc=children(b,mdia),
      mdhd=one(mc,'mdhd'),
      hdlr=one(mc,'hdlr');

    const minf=one(mc,'minf'),
      mic=children(b,minf),
      stbl=one(mic,'stbl'),
      stsd=one(children(b,stbl),'stsd');

    const entries=boxes(b,pbody(stsd)+8,stsd.end);

    assert(entries.length===1
      &&u32(b,pbody(stsd)+4)===1,
      'Configuration de codec multiple non prise en charge');

    assert(
      !['encv','enca','enct','encs'].includes(entries[0].type)
      &&!top.concat(ch).some(x=>x.type==='pssh'),
      'Flux chiffré non pris en charge'
    );

    assert(!tc.some(x=>x.type==='tref'),
      'Références de pistes non prises en charge');

    assert(str(b,pbody(hdlr)+8,4)===kind,
      'Mauvaise piste dans le segment initial');

    const trex=one(
      children(b,one(ch,'mvex')),'trex'
    );

    const t=pbody(trex);

    const id=u32(
      b,pbody(tkhd)+(b[pbody(tkhd)]===1?20:12)
    );

    const scale=u32(
      b,pbody(mdhd)+(b[pbody(mdhd)]===1?20:12)
    );

    assert(scale>0
      &&id===u32(b,t+4)
      &&u32(b,t+8)===1,
      'Métadonnées de piste incohérentes');

    return {
      b,kind,ftyp,mvhd,trak,tc,tkhd,
      mdia,mc,mdhd,minf,mic,stbl,stsd,id,scale,

      defaults:{
        duration:u32(b,t+12),
        size:u32(b,t+16),
        flags:u32(b,t+20)
      },

      samples:[],
      chunks:[],
      first:null,
      next:null,
      minPts:Infinity,
      maxPts:-Infinity
    };
  }

  function parseSegment(b,T,rangeStart=0) {

    const top=boxes(b),
      mdats=top.filter(x=>x.type==='mdat'),
      runs=[];

    for(const moof of top.filter(x=>x.type==='moof')){

      const traf=one(children(b,moof),'traf'),
        tc=children(b,traf),
        tfhd=one(tc,'tfhd'),
        tfdt=one(tc,'tfdt');

      assert(
        !tc.some(x=>['senc','saiz','saio'].includes(x.type)),
        'Chiffrement ou données auxiliaires non pris en charge'
      );

      const f=flags(b,tfhd);
      let p=pbody(tfhd)+4;

      assert(u32(b,p)===T.id,
        'Fragment associé à une autre piste');

      p+=4;

      let base=moof.p;

      if(f&1){
        base=u64(b,p)-rangeStart;
        p+=8;
      }

      if(f&2){
        assert(u32(b,p)===1,
          'Changement de configuration codec');
        p+=4;
      }

      const def={...T.defaults};

      for(const [mask,key] of [
        [8,'duration'],
        [16,'size'],
        [32,'flags']
      ]){
        if(f&mask){
          def[key]=u32(b,p);
          p+=4;
        }
      }

      assert(p<=tfhd.end&&!(f&0x10000),
        'tfhd invalide ou fragment vide');

      const td=pbody(tfdt);

      let dts=b[td]===1
        ?u64(b,td+4)
        :u32(b,td+4);

      assert(Number.isSafeInteger(dts),
        'Timestamp hors limites');

      if(T.first===null)T.first=dts;

      if(T.next!==null){
        assert(Math.abs(dts-T.next)<=1,
          `Discontinuité ${T.kind} : ${dts-T.next} ticks`);
      }

      if(T.next!==null)dts=T.next;

      let pos=null;

      for(const trun of tc.filter(x=>x.type==='trun')){

        const g=flags(b,trun),
          q=pbody(trun),
          ver=b[q];

        assert(ver===0||ver===1,
          'Version trun inconnue');

        const count=u32(b,q+4);

        assert(count>0&&count<=1000000,
          'Nombre échantillons invalide');

        let z=q+8;

        if(g&1){
          pos=base+i32(b,z);
          z+=4;
        }
        else if(pos===null){
          pos=base;
        }

        let firstFlags=null;

        if(g&4){
          firstFlags=u32(b,z);
          z+=4;
        }

        const begin=pos;

        for(let j=0;j<count;j++){

          let duration=def.duration,
            size=def.size,
            fl=j===0&&firstFlags!==null
              ?firstFlags:def.flags,
            cto=0;

          if(g&256){
            duration=u32(b,z);
            z+=4;
          }

          if(g&512){
            size=u32(b,z);
            z+=4;
          }

          if(g&1024){
            fl=u32(b,z);
            z+=4;
          }

          if(g&2048){
            cto=ver===1?i32(b,z):u32(b,z);
            z+=4;
          }

          assert(z<=trun.end&&duration>0&&size>0,
            'Échantillon incomplet');

          const rel=dts-T.first;

          T.samples.push({
            duration,
            size,
            cto,
            sync:!(fl&0x10000)
          });

          T.minPts=Math.min(T.minPts,rel+cto);

          T.maxPts=Math.max(
            T.maxPts,
            rel+cto+duration
          );

          dts+=duration;
          pos+=size;
        }

        assert(
          mdats.some(m=>begin>=pbody(m)&&pos<=m.end),
          'Échantillons hors des données mdat : fragment rejeté'
        );

        runs.push({
          data:b.subarray(begin,pos),
          count
        });
      }

      T.next=dts;
    }

    assert(runs.length,'Fragment sans données média');

    return runs;
  }

  function runsOf(xs){
    const out=[];

    for(const x of xs){
      const last=out.at(-1);

      if(last&&last[1]===x)
        last[0]++;
      else
        out.push([1,x]);
    }

    return out;
  }

  function setDuration(b,orig,kind,duration){

    const out=raw(b,orig),
      p=orig.h,
      ver=out[p];

    assert(ver===0||ver===1,
      'Version de durée non prise en charge');

    const off=p+(
      kind==='tkhd'
        ?(ver?28:20)
        :(ver?24:16)
    );

    if(ver){
      put64(out,off,duration);
    }
    else{
      assert(duration<=0xffffffff,
        'Durée trop grande');
      set32(out,off,duration);
    }

    return out;
  }

  function makeMovie(V,A){

    const tracks=[V,A];

    const movieScale=u32(
      V.b,
      pbody(V.mvhd)+(
        V.b[pbody(V.mvhd)]===1?20:12
      )
    );

    assert(
      movieScale>0
      &&tracks.every(t=>t.samples.length&&t.chunks.length),
      'Piste audio ou vidéo vide'
    );

    assert(V.samples[0].sync,
      'La vidéo ne commence pas par une image de référence');

    const starts=tracks.map(
      t=>(t.first+t.minPts)/t.scale
    );

    const origin=Math.min(...starts);

    assert(Math.max(...starts)-origin<5,
      'Décalage initial audio/vidéo anormal');

    const lengths=tracks.map(
      t=>(t.maxPts-t.minPts)/t.scale
    );

    assert(Math.abs(lengths[0]-lengths[1])<3,
      'Durée audio/vidéo incohérente');

    let movieDuration=0;

    const rebuilt=tracks.map((T,index)=>{

      const b=T.b,
        ss=T.samples,
        shift=Math.max(0,-T.minPts),
        delay=Math.round((starts[index]-origin)*movieScale),
        play=Math.round(lengths[index]*movieScale),
        duration=delay+play;

      movieDuration=Math.max(
        movieDuration,duration
      );

      const times=runsOf(
        ss.map(s=>s.duration)
      );

      const composition=runsOf(
        ss.map(s=>s.cto+shift)
      );

      const stsc=[];

      for(let i=0;i<T.chunks.length;i++){
        if(i===0||
          T.chunks[i].count!==T.chunks[i-1].count){
          stsc.push([i+1,T.chunks[i].count,1]);
        }
      }

      const offsets=new Uint8Array(T.chunks.length*8);

      T.chunks.forEach(
        (c,i)=>put64(offsets,i*8,c.offset)
      );

      const tables=[
        raw(b,T.stsd),

        full('stts',0,[
          words([times.length,...times.flat()])
        ]),

        full('stsc',0,[
          words([stsc.length,...stsc.flat()])
        ]),

        full('stsz',0,[
          words([0,ss.length,...ss.map(s=>s.size)])
        ]),

        full('co64',0,[
          words([T.chunks.length]),
          offsets
        ])
      ];

      if(composition.some(x=>x[1]!==0)){

        tables.push(
          full(
            'ctts',
            composition.some(x=>x[1]<0)?1:0,
            [words([
              composition.length,
              ...composition.flat()
            ])]
          )
        );
      }

      if(T.kind==='vide'){

        const keys=ss.flatMap(
          (s,i)=>s.sync?[i+1]:[]
        );

        tables.push(
          full('stss',0,[
            words([keys.length,...keys])
          ])
        );
      }

      const tkhd=setDuration(
        b,T.tkhd,'tkhd',duration
      );

      const p=T.tkhd.h;

      set32(
        tkhd,p,
        (u32(tkhd,p)&0xff000000)|7
      );

      set32(
        tkhd,
        p+(tkhd[p]===1?20:12),
        index+1
      );

      const mediaDuration=Math.max(
        T.next-T.first,
        T.maxPts+shift
      );

      const mdhd=setDuration(
        b,T.mdhd,'mdhd',mediaDuration
      );

      const minf=box(
        'minf',
        T.mic.map(x=>
          x.type==='stbl'
            ?box('stbl',tables)
            :raw(b,x)
        )
      );

      const mdia=box(
        'mdia',
        T.mc.map(x=>
          x.type==='mdhd'?mdhd:
          x.type==='minf'?minf:
          raw(b,x)
        )
      );

      const edits=new Uint8Array(
        (delay?2:1)*20
      );

      let e=0;

      if(delay){

        put64(edits,0,delay);

        dv(edits).setBigInt64(8,-1n);

        set32(edits,16,0x10000);

        e=20;
      }

      put64(edits,e,play);

      dv(edits).setBigInt64(
        e+8,BigInt(T.minPts+shift)
      );

      set32(edits,e+16,0x10000);

      const edts=box('edts',[
        full('elst',1,[
          words([delay?2:1]),
          edits
        ])
      ]);

      return box('trak',[tkhd,edts,mdia]);

    });

    const mvhd=setDuration(
      V.b,V.mvhd,'mvhd',movieDuration
    );

    set32(mvhd,mvhd.length-4,3);

    return box('moov',[mvhd,...rebuilt]);
  }

  function mdatHeader(n){

    const h=new Uint8Array(16);

    set32(h,0,1);

    h.set([109,100,97,116],4);

    put64(h,8,n);

    return h;
  }

  // ANALYSE DES PLAYLISTS HLS

  function attrs(s){

    const o={};

    for(const m of s.matchAll(
      /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g
    )){
      o[m[1]]=m[2].replace(/^"|"$/g,'');
    }

    return o;
  }

  function lines(s){
    return s.replace(/^\uFEFF/,'')
      .split(/\r?\n/)
      .map(x=>x.trim())
      .filter(Boolean);
  }

  function checkClear(ls){

    for(const l of ls){

      if(
        /^#EXT-X-(?:SESSION-)?KEY:/.test(l)
        &&attrs(l.slice(l.indexOf(':')+1)).METHOD!=='NONE'
      ){
        fail(
          'Flux chiffré : aucun déchiffrement ni contournement.'
        );
      }
    }
  }

  function master(s,url){

    const ls=lines(s),
      variants=[],
      audios=[];

    checkClear(ls);

    for(let i=0;i<ls.length;i++){

      const l=ls[i];

      if(l.startsWith('#EXT-X-MEDIA:')){

        const a=attrs(l.slice(13));

        if(a.TYPE==='AUDIO'&&a.URI){

          audios.push({
            ...a,
            url:abs(a.URI,url)
          });
        }
      }

      if(l.startsWith('#EXT-X-STREAM-INF:')){

        const a=attrs(l.slice(18)),
          u=ls[i+1];

        if(u&&!u.startsWith('#')){

          variants.push({
            ...a,
            url:abs(u,url),

            height:Number(
              a.RESOLUTION?.split('x')[1]||0
            ),

            bw:Number(
              a['AVERAGE-BANDWIDTH']
              ||a.BANDWIDTH||0
            )
          });
        }
      }
    }

    return {variants,audios};
  }

  function media(s,url){

    const ls=lines(s),segs=[];

    checkClear(ls);

    assert(ls[0]==='#EXTM3U',
      'Playlist HLS invalide');

    assert(ls.includes('#EXT-X-ENDLIST'),
      'Flux live / playlist incomplète non pris en charge');

    assert(!ls.includes('#EXT-X-DISCONTINUITY'),
      'Playlist avec discontinuités non prise en charge');

    let init=null,
      duration=0,
      pending=null,
      previous=null,
      elapsed=0;

    function range(spec,u,prev){

      if(!spec)return null;

      const m=/^(\d+)(?:@(\d+))?$/.exec(spec);

      assert(m,'BYTERANGE invalide');

      const len=Number(m[1]);

      const start=m[2]!==undefined
        ?Number(m[2])
        :prev?.url===u
          ?prev.end+1:NaN;

      assert(
        Number.isSafeInteger(start)
        &&Number.isSafeInteger(len)
        &&len>0,
        'BYTERANGE sans offset'
      );

      return {
        start,
        end:start+len-1
      };
    }

    for(const l of ls){

      if(l.startsWith('#EXT-X-MAP:')){

        const a=attrs(l.slice(11)),
          u=abs(a.URI,url),
          r=range(a.BYTERANGE,u,null),
          next={url:u,range:r};

        assert(
          !init
          ||JSON.stringify(init)===JSON.stringify(next),
          'Plusieurs init segments non pris en charge'
        );

        init=next;
      }

      else if(l.startsWith('#EXTINF:')){

        duration=Number(
          l.slice(8).split(',')[0]
        );
      }

      else if(l.startsWith('#EXT-X-BYTERANGE:')){

        pending=l.slice(17);
      }

      else if(!l.startsWith('#')){

        const u=abs(l,url),
          r=range(pending,u,previous);

        assert(duration>0,
          'Durée de segment invalide');

        segs.push({
          url:u,
          range:r,
          time:elapsed,
          duration
        });

        elapsed+=duration;

        previous=r
          ?{url:u,end:r.end}
          :null;

        pending=null;
        duration=0;
      }
    }

    assert(init&&segs.length,
      'Ce script nécessite du HLS CMAF/fMP4 (pas de MPEG-TS).');

    return {init,segs,elapsed};
  }

  // TÉLÉCHARGEMENTS ET VÉRIFICATION RÉSEAU

  const activeRequests=new Set();

  let cancelled=false;

  function get(url,range=null,asText=false){

    return new Promise((resolve,reject)=>{

      if(cancelled){
        return reject(new Error('Annulé'));
      }

      try{

        const u=new URL(url);

        assert(
          u.protocol==='https:'
          &&/(^|\.)(arte\.tv|akamaized\.net|akamaihd\.net)$/i
            .test(u.hostname),
          'CDN non autorisé'
        );

      }
      catch(e){
        return reject(e);
      }

      let req;

      const done=(fn,v)=>{
        activeRequests.delete(req);
        fn(v);
      };

      req=GM_xmlhttpRequest({

        method:'GET',
        url,

        responseType:asText
          ?'text':'arraybuffer',

        timeout:45000,

        anonymous:true,

        headers:range?{
          Range:`bytes=${range.start}-${range.end}`
        }:{},

        onload:r=>{

          try{

            assert(
              r.status>=200&&r.status<300,
              `HTTP ${r.status} : ${new URL(url).hostname}`
            );

            if(asText){

              return done(resolve,{
                text:r.responseText||r.response,
                url:r.finalUrl||url
              });
            }

            const bytes=new Uint8Array(r.response);

            if(range){

              const expected=
                range.end-range.start+1;

              assert(bytes.length===expected,
                'Taille BYTERANGE inattendue');

              if(r.status===206){

                const m=
                  /^content-range:\s*bytes\s+(\d+)-(\d+)\//im
                  .exec(r.responseHeaders||'');

                assert(
                  m
                  &&Number(m[1])===range.start
                  &&Number(m[2])===range.end,
                  'Content-Range inattendu'
                );
              }

              else{

                assert(range.start===0,
                  'Le CDN ne respecte pas Range');
              }
            }

            done(resolve,bytes);
          }

          catch(e){
            done(reject,e);
          }
        },

        onerror:()=>done(
          reject,
          new Error(
            'Erreur réseau : '+new URL(url).hostname
          )
        ),

        ontimeout:()=>done(
          reject,
          new Error('Délai réseau dépassé')
        ),

        onabort:()=>done(
          reject,
          new Error('Annulé')
        )
      });

      activeRequests.add(req);
    });
  }

  async function retry(item){

    for(let n=0;;n++){

      try{
        return await get(item.url,item.range);
      }

      catch(e){

        if(cancelled||n>=2)throw e;

        await new Promise(
          r=>setTimeout(r,500*(n+1))
        );
      }
    }
  }

  async function loadPlaylist(url){

    const p=await get(url,null,true);

    return {
      ...p,
      parsed:master(p.text,p.url)
    };
  }

  const french=a=>
    /^(fr|fra|fre)([-_]|$)/i.test(a.LANGUAGE||'')
    ||/VF-FRA|français|french/i.test(
      [a.NAME,a.url].join(' ')
    );

  const rankAudio=a=>
    Number(french(a))*100
    +Number(a.DEFAULT==='YES')*10
    -Number(
      /audiodescription|audio.description|descriptive/i
      .test(a.NAME||'')
    )*30;

  if(typeof module==='object'&&module.exports){

    module.exports={
      boxes,
      readTrack,
      parseSegment,
      makeMovie,
      mdatHeader,
      raw,
      master,
      media
    };

    return;
  }

  // DÉTECTION AUTOMATIQUE DU FLUX ARTE

  const candidates=new Map();

  let page=location.href,
    ui=null,
    busy=false;

  const programId=()=>location.pathname
    .match(/\d{6}-\d{3}-[A-Z]/i)?.[0]
    ?.toUpperCase();

  function seen(name){

    try{

      const u=new URL(name);

      if(!/\.m3u8$/i.test(u.pathname))return;

      if(!/^https:$/.test(u.protocol))return;

      const id=programId();

      if(id&&!u.pathname.toUpperCase().includes(id))
        return;

      const existed=candidates.has(u.href);

      candidates.set(u.href,Date.now());

      if(!existed)refresh();
    }

    catch{}
  }

  function scan(){

    if(location.href!==page){

      page=location.href;

      candidates.clear();

      if(!busy)
        status('En attente du flux HLS…');
    }

    for(const e of performance.getEntriesByType('resource')){
      seen(e.name);
    }
  }

  try{

    const po=new PerformanceObserver(list=>{

      for(const e of list.getEntries()){
        seen(e.name);
      }
    });

    po.observe({
      type:'resource',
      buffered:true
    });
  }

  catch{}

  try{
    performance.setResourceTimingBufferSize(4000);
  }

  catch{}

  function urls(){

    const id=programId();

    return [...candidates.keys()].filter(
      u=>!id||new URL(u).pathname
        .toUpperCase().includes(id)
    );
  }

  function masterUrl(){

    const list=urls();

    return list.findLast(
      u=>/\d{6}-\d{3}-[A-Z]\.m3u8$/i
        .test(new URL(u).pathname)
    )

    ||list.findLast(
      u=>!/_v\d|_aud_|_st_|subtitle|audio/i
        .test(new URL(u).pathname)
    )

    ||null;
  }

  function status(s){

    if(ui)ui.label.textContent=s;
  }

  function refresh(){

    if(!ui)return;

    const u=masterUrl();

    ui.download.disabled=busy||!u;

    ui.copy.disabled=!u;

    ui.stop.hidden=!busy;

    if(!busy&&u)
      status('Flux HLS détecté');
  }

  function title(){

    const h=document.querySelector('h1')
      ?.textContent?.trim()
      ||document.title
      ||'ARTE';

    return (
      h.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_')
        .trim()
        .slice(0,120)
      ||'ARTE'
    )+'.mp4';
  }

  // OVERLAY

  function position(){

    if(!ui)return;

    const videos=[...document.querySelectorAll('video')]

      .map(v=>({
        v,
        r:v.getBoundingClientRect()
      }))

      .filter(x=>
        x.r.width>100
        &&x.r.height>80
        &&x.r.bottom>0
        &&x.r.top<innerHeight
      )

      .sort((a,b)=>
        b.r.width*b.r.height
        -a.r.width*a.r.height
      );

    const r=videos[0]?.r;

    ui.host.style.top=r
      ?`${Math.max(8,r.top+12)}px`
      :'auto';

    ui.host.style.bottom=r
      ?'auto':'16px';

    ui.host.style.right=r
      ?`${Math.max(12,innerWidth-r.right+12)}px`
      :'16px';
  }

  function mount(){

    if(ui||!document.body)return;

    const host=document.createElement('div');

    host.style.cssText=`
      position:fixed;
      z-index:2147483647;
      right:16px;
      bottom:16px;
      max-width:calc(100vw - 24px);
    `;

    const root=host.attachShadow({
      mode:'closed'
    });

    root.innerHTML=`
      <style>

        :host{
          font:13px system-ui;
          color:#fff;
        }

        .panel{
          background:#161616ed;
          border:1px solid #ffffff36;
          border-radius:10px;
          padding:8px;
          box-shadow:0 3px 14px #0007;
        }

        .row{
          display:flex;
          gap:6px;
          align-items:center;
        }

        button{
          border:0;
          border-radius:6px;
          padding:8px 10px;
          background:#ed4b23;
          color:white;
          font:600 13px system-ui;
          cursor:pointer;
        }

        button.secondary{
          background:#414141;
        }

        button:disabled{
          opacity:.5;
          cursor:default;
        }

        select{
          max-width:105px;
          background:#333;
          color:white;
          border:1px solid #666;
          padding:6px;
          border-radius:5px;
        }

        .label{
          margin-top:5px;
          max-width:340px;
          font:12px system-ui;
          color:#ddd;
          overflow-wrap:anywhere;
        }

        [hidden]{
          display:none!important;
        }

      </style>

      <div class="panel">

        <div class="row">

          <button id="dl">⬇ Télécharger</button>

          <select id="q" title="Qualité maximale">
            <option value="1080">1080p</option>
            <option value="720">720p</option>
            <option value="432">432p</option>
          </select>

          <button class="secondary" id="copy"
            title="Copier le manifeste HLS">
            Lien
          </button>

          <button class="secondary" id="stop" hidden>
            Stop
          </button>

        </div>

        <div class="label" id="label">
          En attente du flux HLS…
        </div>

      </div>
    `;

    document.body.append(host);

    ui={

      host,

      download:root.querySelector('#dl'),

      copy:root.querySelector('#copy'),

      stop:root.querySelector('#stop'),

      q:root.querySelector('#q'),

      label:root.querySelector('#label')
    };

    ui.download.onclick=download;

    ui.copy.onclick=()=>{

      const u=masterUrl();

      if(u){

        GM_setClipboard(u,'text');

        status('Lien HLS copié');
      }
    };

    ui.stop.onclick=()=>{

      cancelled=true;

      for(const r of activeRequests){
        r.abort();
      }

      status('Annulation…');
    };

    position();

    refresh();
  }

  // TÉLÉCHARGEMENT ET REMUXAGE

  async function download(){

    if(busy)return;

    const url=masterUrl();

    if(!url)return;

    busy=true;

    cancelled=false;

    refresh();

    let writer=null,
      parts=[],
      pending=new Map();

    const filename=title(),
      maxHeight=Number(ui.q.value);

    try{

      // Écriture directe sur disque.

      if(typeof window.showSaveFilePicker==='function'){

        try{

          const h=await window.showSaveFilePicker({

            suggestedName:filename,

            types:[{
              description:'Vidéo MP4',
              accept:{
                'video/mp4':['.mp4']
              }
            }]
          });

          writer=await h.createWritable();
        }

        catch(e){

          if(e.name==='AbortError')
            throw new Error('Annulé');

          if(![
            'SecurityError',
            'NotAllowedError',
            'TypeError'
          ].includes(e.name)){
            throw e;
          }
        }
      }

      if(!writer&&!confirm(
        'Enregistrement direct indisponible : '
        +'la vidéo sera temporairement stockée en RAM. Continuer ?'
      )){
        throw new Error('Annulé');
      }

      status('Lecture du manifeste…');

      const p=await loadPlaylist(url);

      const {variants,audios}=p.parsed;

      assert(
        variants.length,
        'Manifeste maître non détecté. Lance la vidéo puis réessaie.'
      );

      const ordered=variants.slice().sort(
        (a,b)=>b.height-a.height||b.bw-a.bw
      );

      const v=ordered.find(
        x=>x.height<=maxHeight
      )||ordered.at(-1);

      const group=audios.filter(
        a=>a['GROUP-ID']===v.AUDIO
      ).sort(
        (a,b)=>rankAudio(b)-rankAudio(a)
      );

      // La piste française est obligatoire.

      const a=group.find(french);

      assert(
        a,
        'Aucune piste audio française trouvée pour cette qualité.'
      );

      const [vp,ap]=await Promise.all([
        loadPlaylist(v.url),
        loadPlaylist(a.url)
      ]);

      const V=media(vp.text,vp.url);

      const A=media(ap.text,ap.url);

      assert(
        Math.abs(V.elapsed-A.elapsed)<
        Math.max(
          3,
          V.segs[0].duration,
          A.segs[0].duration
        ),
        'Durées vidéo/audio incompatibles'
      );

      const [vi,ai]=await Promise.all([
        retry(V.init),
        retry(A.init)
      ]);

      const VT=readTrack(vi,'vide');

      const AT=readTrack(ai,'soun');

      let size=0,
        done=0;

      const write=async b=>{

        if(cancelled)fail('Annulé');

        size+=b.byteLength;

        if(writer){

          await writer.write(b);
        }

        else{

          assert(
            size<900*1024*1024,
            'Limite RAM (900 Mio) : utilise un navigateur '
            +'avec enregistrement direct sur disque.'
          );

          parts.push(b);
        }
      };

      const ftyp=raw(vi,VT.ftyp);

      await write(ftyp);

      await write(mdatHeader(16));

      const queue=[

        ...V.segs.map(x=>({
          ...x,
          track:VT
        })),

        ...A.segs.map(x=>({
          ...x,
          track:AT
        }))

      ].sort((a,b)=>a.time-b.time);

      const total=queue.length;

      const started=performance.now();

      // MODIFIER POUR AJUSTER LE DÉBIT.
      // 16 = valeur par défaut.

      const CONCURRENCY=16;

      let next=0;

      function prefetch(){

        while(
          !cancelled
          &&pending.size<CONCURRENCY
          &&next<total
        ){

          const i=next++;

          pending.set(
            i,

            retry(queue[i]).then(
              bytes=>({bytes}),
              error=>({error})
            )
          );
        }
      }

      prefetch();

      for(let i=0;i<total;i++){

        if(cancelled)fail('Annulé');

        const result=await pending.get(i);

        if(result.error)
          throw result.error;

        pending.delete(i);

        prefetch();

        const item=queue[i];

        // Validation et extraction des données média.

        for(const run of parseSegment(

          result.bytes,

          item.track,

          item.range?.start||0

        )){

          item.track.chunks.push({
            offset:size,
            count:run.count
          });

          await write(run.data);
        }

        done++;

        const sec=Math.max(
          .1,
          (performance.now()-started)/1000
        );

        status(

          `${v.height||'?'}p · `

          +`${a.LANGUAGE||'audio'} · `

          +`${(done/total*100).toFixed(1)} % · `

          +`${(size/1048576).toFixed(0)} Mio · `

          +`${(size/1048576/sec).toFixed(1)} Mio/s · `

          +`${Math.ceil(sec/done*(total-done))}s`
        );
      }

      // Reconstruction des tables MP4.

      status(
        'Finalisation MP4 et vérification des pistes…'
      );

      const mdatSize=size-ftyp.length;

      await write(makeMovie(VT,AT));

      if(writer){

        await writer.seek(ftyp.length);

        await writer.write(mdatHeader(mdatSize));

        await writer.close();

        writer=null;
      }

      else{

        parts[1]=mdatHeader(mdatSize);

        const blob=new Blob(
          parts,
          {type:'video/mp4'}
        );

        const u=URL.createObjectURL(blob);

        const link=document.createElement('a');

        link.href=u;

        link.download=filename;

        document.body.append(link);

        link.click();

        link.remove();

        setTimeout(
          ()=>URL.revokeObjectURL(u),
          120000
        );
      }

      status(

        `Terminé : ${(size/1048576).toFixed(0)} Mio · `

        +`${VT.samples.length} images · `

        +`${AT.samples.length} paquets audio`
      );

    }

    catch(e){

      cancelled=true;

      for(const r of activeRequests){
        r.abort();
      }

      if(writer){

        try{
          await writer.abort();
        }

        catch{}
      }

      status('Erreur : '+e.message);

      console.error('[ARTE HLS]',e);
    }

    finally{

      await Promise.allSettled(
        [...pending.values()]
      );

      pending.clear();

      parts=[];

      busy=false;

      cancelled=false;

      ui.download.disabled=!masterUrl();

      ui.copy.disabled=!masterUrl();

      ui.stop.hidden=true;
    }
  }

  // INITIALISATION

  document.addEventListener(
    'DOMContentLoaded',
    ()=>{
      mount();
      scan();
    }
  );

  window.addEventListener(
    'scroll',
    position,
    {passive:true}
  );

  window.addEventListener(
    'resize',
    position
  );

  setInterval(()=>{

    mount();

    if(location.href!==page)
      scan();

    position();

  },1000);

  if(document.readyState!=='loading'){

    mount();

    scan();
  }

})();
