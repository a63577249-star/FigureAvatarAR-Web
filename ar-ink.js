import * as THREE from 'three';

// Some AR viewers discard opacity textures. Convert black, transparent
// lettering to opaque triangles clipped to the ink in the original UV map.
export function createInkBaker() {
  const maps=new Map();
  const ink=new THREE.MeshStandardMaterial({color:0x080808,roughness:1});
  let inkCount=0;

  function readInk(texture) {
    if(maps.has(texture))return maps.get(texture);
    maps.set(texture,null);
    const image=texture.image;
    if(!image?.width||!image?.height)return null;
    try {
      const scale=Math.min(1,1024/Math.max(image.width,image.height));
      const canvas=document.createElement('canvas');
      const w=canvas.width=Math.max(1,Math.round(image.width*scale));
      const h=canvas.height=Math.max(1,Math.round(image.height*scale));
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      ctx.drawImage(image,0,0,w,h);
      const pixels=ctx.getImageData(0,0,w,h).data;
      let clear=0,dark=0,colored=0;
      for(let i=0;i<pixels.length;i+=4) {
        if(pixels[i+3]<32)clear++;
        if(pixels[i+3]>=128) {
          dark++;
          if(Math.max(pixels[i],pixels[i+1],pixels[i+2])>16)colored++;
        }
      }
      if(!clear||!dark||colored/dark>.01)return null;
      const rows=[];
      for(let y=0;y<h;y++) {
        const runs=[];
        let start=-1;
        for(let x=0;x<=w;x++) {
          const on=x<w&&pixels[(y*w+x)*4+3]>=128;
          if(on&&start<0)start=x;
          if(!on&&start>=0){runs.push([start/w,x/w]);start=-1;}
        }
        rows.push(runs);
      }
      const result={rows};maps.set(texture,result);return result;
    }catch{return null;}
  }

  function convert(source,material) {
    if(Array.isArray(material)||!material?.map||material.opacity<.99||material.alphaMap)return null;
    const texture=material.map, data=readInk(texture);
    if(!data)return null;
    const uv=source.getAttribute(texture.channel ? 'uv'+texture.channel : 'uv');
    const pos=source.getAttribute('position'),norm=source.getAttribute('normal');
    if(!uv||!pos||!norm)return null;
    const {rows}=data, height=rows.length;
    if(texture.matrixAutoUpdate)texture.updateMatrix();
    const transform=texture.matrix;
    const index=source.index, count=index?index.count:pos.count;
    const positions=[],normals=[];
    const vertex=i=>{
      const id=index?index.getX(i):i;
      const st=new THREE.Vector2().fromBufferAttribute(uv,id).applyMatrix3(transform);
      if(texture.flipY)st.y=1-st.y;
      return {u:st.x,v:st.y,p:new THREE.Vector3().fromBufferAttribute(pos,id),
        n:new THREE.Vector3().fromBufferAttribute(norm,id)};
    };
    const mix=(a,b,t)=>({u:a.u+(b.u-a.u)*t,v:a.v+(b.v-a.v)*t,
      p:a.p.clone().lerp(b.p,t),n:a.n.clone().lerp(b.n,t)});
    function clip(poly,axis,bound,keepGreater) {
      if(!poly.length)return poly;
      const out=[];
      let a=poly[poly.length-1], da=(a[axis]-bound)*(keepGreater?1:-1);
      for(const b of poly) {
        const db=(b[axis]-bound)*(keepGreater?1:-1);
        if((da>=0)!==(db>=0))out.push(mix(a,b,da/(da-db)));
        if(db>=0)out.push(b);
        a=b;da=db;
      }
      return out;
    }
    const tiles=(min,max,wrap)=>wrap===THREE.ClampToEdgeWrapping ? [0] :
      Array.from({length:Math.floor(max)-Math.floor(min)+1},(_,i)=>Math.floor(min)+i);
    // Bounds of one interval, including the clamped edge or mirrored tiles.
    const interval=(a,b,t,wrap,min,max)=>{
      if(wrap===THREE.ClampToEdgeWrapping)return [a===0?Math.min(0,min):a,b===1?Math.max(1,max):b];
      if(wrap===THREE.MirroredRepeatWrapping&&Math.abs(t%2)===1)return [t+1-b,t+1-a];
      return [t+a,t+b];
    };
    for(let i=0;i+2<count;i+=3) {
      const tri=[vertex(i),vertex(i+1),vertex(i+2)];
      const u0=Math.min(...tri.map(v=>v.u)),u1=Math.max(...tri.map(v=>v.u));
      const v0=Math.min(...tri.map(v=>v.v)),v1=Math.max(...tri.map(v=>v.v));
      // Avoid exploding on unusual UVs. The caller can use the regular
      // material if the texture is repeated over a very large area.
      if(u1-u0>4||v1-v0>4)return null;
      for(const ty of tiles(v0,v1,texture.wrapT)) {
        for(let y=0;y<height;y++) {
          const [bottom,top]=interval(y/height,(y+1)/height,ty,texture.wrapT,v0,v1);
          if(top<v0||bottom>v1)continue;
          for(const tx of tiles(u0,u1,texture.wrapS))for(const run of rows[y]) {
            const [left,right]=interval(run[0],run[1],tx,texture.wrapS,u0,u1);
            if(right<u0||left>u1)continue;
            let poly=clip(tri,'u',left,true);
            poly=clip(poly,'u',right,false);
            poly=clip(poly,'v',bottom,true);
            poly=clip(poly,'v',top,false);
            for(let j=1;j+1<poly.length;j++) {
              for(const v of [poly[0],poly[j],poly[j+1]]) {
                const n=v.n.clone().normalize();
                // Keep the ink just above the underlying mask surface.
                const p=v.p.clone().addScaledVector(n,.00015);
                positions.push(p.x,p.y,p.z);normals.push(n.x,n.y,n.z);
              }
              if(positions.length>4500000)return null;
            }
          }
        }
      }
    }
    if(!positions.length)return null;
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geometry.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));
    inkCount++;
    return {geometry,material:ink};
  }
  return {convert,get count(){return inkCount;},dispose:()=>ink.dispose()};
}
