#!/usr/bin/env node
// Convert an MMD PMX model to a static GLB. Diffuse images are embedded; PMX
// skeletons, physics, morphs, toon shading and sphere maps are intentionally
// omitted so the result can be re-rigged by FigureAvatarAR.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

class Reader {
  constructor(buffer, encoding) { this.b = buffer; this.o = 0; this.encoding = encoding; }
  u8() { return this.b.readUInt8(this.o++); }
  u16() { const n = this.b.readUInt16LE(this.o); this.o += 2; return n; }
  u32() { const n = this.b.readUInt32LE(this.o); this.o += 4; return n; }
  i8() { const n = this.b.readInt8(this.o); this.o++; return n; }
  i16() { const n = this.b.readInt16LE(this.o); this.o += 2; return n; }
  i32() { const n = this.b.readInt32LE(this.o); this.o += 4; return n; }
  f32() { const n = this.b.readFloatLE(this.o); this.o += 4; return n; }
  skip(n) { this.o += n; if (this.o > this.b.length) throw new Error('PMXデータが途中で終わっています。'); }
  text() {
    const size = this.i32();
    if (size < 0 || size > this.b.length - this.o) throw new Error('PMX文字列の長さが不正です。');
    const bytes = this.b.subarray(this.o, this.o + size); this.o += size;
    return (this.encoding === 0 ? bytes.toString('utf16le') : bytes.toString('utf8')).replace(/\0/g, '').trim();
  }
  index(size, signed = false) {
    if (size === 1) return signed ? this.i8() : this.u8();
    if (size === 2) return signed ? this.i16() : this.u16();
    if (size === 4) return signed ? this.i32() : this.u32();
    throw new Error(`PMX index size ${size} は未対応です。`);
  }
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  return table;
})();
function crc32(bytes) { let c = 0xffffffff; for (const value of bytes) c = crcTable[(c ^ value) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function pngChunk(type, data) {
  const name = Buffer.from(type), length = Buffer.alloc(4), crc = Buffer.alloc(4);
  length.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, crc]);
}
function rgbaToPng(width, height, rgba) {
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(rows)), pngChunk('IEND', Buffer.alloc(0))]);
}
function decodeTga(bytes) {
  if (bytes.length < 18) throw new Error('TGAヘッダーが短すぎます。');
  const idLength=bytes[0], cmap=bytes[1], type=bytes[2], width=bytes.readUInt16LE(12), height=bytes.readUInt16LE(14), depth=bytes[16], descriptor=bytes[17];
  if (cmap !== 0 || ![2,3,10,11].includes(type) || ![8,24,32].includes(depth) || width < 1 || height < 1) throw new Error('このTGA形式は未対応です。');
  const bpp=depth>>3, start=18+idLength, pixelCount=width*height, out=Buffer.alloc(pixelCount*4); let p=start, q=0;
  const put=(i)=>{const x=i%width,y=Math.floor(i/width),ox=(descriptor&0x10)?width-1-x:x,oy=(descriptor&0x20)?y:height-1-y,d=(oy*width+ox)*4;
    if(depth===8){const g=bytes[p++];out[d]=g;out[d+1]=g;out[d+2]=g;out[d+3]=255;}else{out[d]=bytes[p+2];out[d+1]=bytes[p+1];out[d+2]=bytes[p];out[d+3]=bpp===4?bytes[p+3]:255;p+=bpp;}};
  if(type===2||type===3){for(let i=0;i<pixelCount;i++)put(i);}
  else {while(q<pixelCount){const packet=bytes[p++],run=(packet&0x7f)+1;if(packet&0x80){const pixel=Buffer.from(bytes.subarray(p,p+bpp));p+=bpp;for(let j=0;j<run;j++){const before=p;if(depth===8){const g=pixel[0];const i=q++,x=i%width,y=Math.floor(i/width),ox=descriptor&0x10?width-1-x:x,oy=descriptor&0x20?y:height-1-y,d=(oy*width+ox)*4;out[d]=out[d+1]=out[d+2]=g;out[d+3]=255;}else{const i=q++,x=i%width,y=Math.floor(i/width),ox=descriptor&0x10?width-1-x:x,oy=descriptor&0x20?y:height-1-y,d=(oy*width+ox)*4;out[d]=pixel[2];out[d+1]=pixel[1];out[d+2]=pixel[0];out[d+3]=bpp===4?pixel[3]:255;}p=before;}}else{for(let j=0;j<run;j++)put(q++);}}}
  return rgbaToPng(width,height,out);
}
function decodeBmp(bytes) {
  if (bytes.toString('ascii',0,2)!=='BM' || bytes.length<54) throw new Error('BMP形式が不正です。');
  const offset=bytes.readUInt32LE(10), dib=bytes.readUInt32LE(14), width=bytes.readInt32LE(18), rawHeight=bytes.readInt32LE(22), bpp=bytes.readUInt16LE(28), compression=bytes.readUInt32LE(30);
  if(dib<40||width<1||rawHeight===0||![24,32].includes(bpp)||compression!==0)throw new Error('このBMP形式は未対応です。');
  const height=Math.abs(rawHeight),stride=Math.floor((width*bpp+31)/32)*4,topDown=rawHeight<0,rgba=Buffer.alloc(width*height*4),bytesPerPixel=bpp>>3;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){const sy=topDown?y:height-1-y,s=offset+sy*stride+x*bytesPerPixel,d=(y*width+x)*4;rgba[d]=bytes[s+2];rgba[d+1]=bytes[s+1];rgba[d+2]=bytes[s];rgba[d+3]=bpp===32?bytes[s+3]:255;}
  return rgbaToPng(width,height,rgba);
}
function imageAsPng(file) {
  const ext=path.extname(file).toLowerCase(),bytes=fs.readFileSync(file);
  if(ext==='.tga')return decodeTga(bytes);
  if(ext==='.bmp')return decodeBmp(bytes);
  if(ext==='.png')return bytes;
  throw new Error(`拡散テクスチャ ${path.basename(file)} はPNG/TGA/BMP以外の形式です。`);
}
function pngAlphaStats(bytes) {
  if (bytes.length < 26 || bytes.toString('ascii', 1, 4) !== 'PNG') return null;
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20),bitDepth=bytes[24],colorType=bytes[25];
  let offset=8,palette=null,transparency=null;const compressed=[];
  while(offset+12<=bytes.length){const length=bytes.readUInt32BE(offset),type=bytes.toString('ascii',offset+4,offset+8),data=bytes.subarray(offset+8,offset+8+length);if(type==='IDAT')compressed.push(data);else if(type==='PLTE')palette=data;else if(type==='tRNS')transparency=data;if(type==='IEND'||offset+12+length>bytes.length)break;offset+=12+length;}
  if(bitDepth!==8||!width||!height)return null;
  const channels=colorType===6?4:colorType===4?2:colorType===3?1:0;if(!channels||colorType===3&&!palette)return null;
  const rowBytes=width*channels,raw=zlib.inflateSync(Buffer.concat(compressed));let previous=Buffer.alloc(rowBytes),transparent=0,partial=0,opaque=0,cursor=0;
  const paeth=(a,b,c)=>{const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;};
  for(let y=0;y<height;y++){const filter=raw[cursor++],row=Buffer.from(raw.subarray(cursor,cursor+rowBytes));cursor+=rowBytes;if(filter>0&&filter<5){for(let i=0;i<rowBytes;i++){const a=i>=channels?row[i-channels]:0,b=previous[i]||0,c=i>=channels?(previous[i-channels]||0):0,predictor=filter===1?a:filter===2?b:filter===3?Math.floor((a+b)/2):paeth(a,b,c);row[i]=(row[i]+predictor)&255;}}else if(filter!==0)throw new Error('PNGのフィルター形式が不正です。');
    for(let x=0;x<width;x++){let alpha=255;if(colorType===6)alpha=row[x*4+3];else if(colorType===4)alpha=row[x*2+1];else{const index=row[x];alpha=index<(transparency?.length||0)?transparency[index]:255;}if(alpha===0)transparent++;else if(alpha<255)partial++;else opaque++;}previous=row;}
  const count=width*height;return {hasAlpha:transparent+partial>0,partialRatio:partial/count,transparentRatio:transparent/count,opaqueRatio:opaque/count};
}
function findTexture(root, reference) {
  if (!reference) return null;
  const clean=reference.replace(/[\\/]+/g,path.sep).replace(/^\.[\\/]/,'');
  const direct=path.resolve(root,clean); if(fs.existsSync(direct)&&fs.statSync(direct).isFile())return direct;
  const target=path.basename(clean).toLowerCase();
  const stack=[root];
  while(stack.length){const dir=stack.pop();let entries;try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch{continue;}
    for(const entry of entries){const full=path.join(dir,entry.name);if(entry.isDirectory())stack.push(full);else if(entry.name.toLowerCase()===target)return full;}}
  return null;
}
function parsePmx(file) {
  const b=fs.readFileSync(file),r=new Reader(b,1);
  if(b.toString('ascii',0,4)!=='PMX ')throw new Error('PMXファイルではありません。');
  r.o=4;const version=r.f32(),headerSize=r.u8(),header=Array.from(b.subarray(r.o,r.o+headerSize));r.o+=headerSize;
  const [encoding,additionalUV,vertexIndexSize,textureIndexSize,materialIndexSize,boneIndexSize,morphIndexSize,rigidBodyIndexSize]=header;
  if(header.length<8)throw new Error('PMXヘッダーが不正です。');
  r.encoding=encoding;
  const modelName=r.text();r.text();r.text();r.text();
  const vertexCount=r.i32(),positions=new Float32Array(vertexCount*3),normals=new Float32Array(vertexCount*3),uvs=new Float32Array(vertexCount*2);
  const sourceIndices=new Int32Array(vertexCount*4).fill(-1),sourceWeights=new Float32Array(vertexCount*4);
  for(let v=0;v<vertexCount;v++){
    for(let k=0;k<3;k++)positions[v*3+k]=r.f32();for(let k=0;k<3;k++)normals[v*3+k]=r.f32();for(let k=0;k<2;k++)uvs[v*2+k]=r.f32();
    r.skip(additionalUV*16);const weightType=r.u8();
    const slots=weightType===0?1:weightType===1||weightType===3?2:weightType===2||weightType===4?4:0;
    if(slots){
      for(let s=0;s<slots;s++)sourceIndices[v*4+s]=r.index(boneIndexSize,true);
      if(slots===1)sourceWeights[v*4]=1;
      else if(slots===2){const w=r.f32();sourceWeights[v*4]=w;sourceWeights[v*4+1]=1-w;}
      else for(let s=0;s<4;s++)sourceWeights[v*4+s]=r.f32();
      if(weightType===3)r.skip(36);
    }
    else throw new Error(`PMX weight type ${weightType} は未対応です。`);
    r.skip(4);
  }
  const indexCount=r.i32(),indices=new Uint32Array(indexCount);for(let i=0;i<indexCount;i++)indices[i]=r.index(vertexIndexSize);
  const textureCount=r.i32(),textures=[];for(let i=0;i<textureCount;i++)textures.push(r.text());
  const materialCount=r.i32(),materials=[];
  for(let i=0;i<materialCount;i++){
    const name=r.text();r.text();const diffuse=[r.f32(),r.f32(),r.f32(),r.f32()];r.skip(12);const shininess=r.f32();const ambient=[r.f32(),r.f32(),r.f32()];const flags=r.u8();r.skip(20);
    const textureIndex=r.index(textureIndexSize,true),sphereTextureIndex=r.index(textureIndexSize,true);r.u8();const sharedToon=r.u8();if(sharedToon)r.u8();else r.index(textureIndexSize,true);r.text();const surfaceIndexCount=r.i32();
    materials.push({name,diffuse,shininess,ambient,flags,textureIndex,surfaceIndexCount});
  }
  if(r.o>b.length)throw new Error('PMXの材質データが途中で終わっています。');
  const boneCount=r.i32(),bones=[];
  for(let i=0;i<boneCount;i++){
    const name=r.text();r.text();
    const position=[r.f32(),r.f32(),r.f32()];const parent=r.index(boneIndexSize,true);r.i32();
    const flags=r.u16();
    if(flags&1)r.index(boneIndexSize,true);else r.skip(12);
    if(flags&0x0300){r.index(boneIndexSize,true);r.f32();}
    if(flags&0x0400)r.skip(12);
    if(flags&0x0800)r.skip(24);
    if(flags&0x2000)r.i32();
    if(flags&0x0020){
      r.index(boneIndexSize,true);r.i32();r.f32();
      const links=r.i32();
      for(let j=0;j<links;j++){r.index(boneIndexSize,true);if(r.u8())r.skip(24);}
    }
    bones.push({name,parent,position});
  }
  return {modelName,version,positions,normals,uvs,indices,textures,materials,sourceIndices,sourceWeights,bones};
}

// Reference weights are stored as custom glTF attributes. They remain
// available when the static mesh is opened in the rigging editor.
const referenceNames=['hip','supine','chest','neck','head','LeftShoulder','LeftUpperArm','LeftElbow','LeftWrist','RightShoulder','RightUpperArm','RightElbow','RightWrist','LeftUpperLeg','LeftKnee','LeftAnkle','RightUpperLeg','RightKnee','RightAnkle'];
function referenceBoneMap(bones){
  const direct=name=>{
    if(/^(頭|髪|目|顔|あご)/.test(name))return 'head';
    if(/^首/.test(name))return 'neck';
    if(/^(上半身2|上半身２|胸)/.test(name))return 'chest';
    if(/^上半身/.test(name))return 'supine';
    if(/^(下半身|センター|グルーブ|腰)/.test(name))return 'hip';
    const match=/^(左|右)(.*)/.exec(name);if(!match)return null;
    const side=match[1]==='左'?'Left':'Right',part=match[2];
    if(/^肩/.test(part))return side+'Shoulder';
    if(/^(腕|上腕)/.test(part))return side+'UpperArm';
    if(/^(ひじ|肘|手捩|手首|手|指|親指|人指|中指|薬指|小指)/.test(part))return side+(/^(ひじ|肘|手捩)/.test(part)?'Elbow':'Wrist');
    if(/^(足首|つま先|爪先|足先)/.test(part))return side+'Ankle';
    if(/^(ひざ|膝)/.test(part))return side+'Knee';
    if(/^(足|太もも|腿)/.test(part))return side+'UpperLeg';
    return null;
  };
  return bones.map((_,i)=>{
    const seen=new Set();
    while(i>=0&&i<bones.length&&!seen.has(i)){
      seen.add(i);const name=direct(bones[i].name);
      if(name)return referenceNames.indexOf(name);
      i=bones[i].parent;
    }
    return 0;
  });
}
function referenceAttributes(model){
  const mapping=referenceBoneMap(model.bones),count=model.positions.length/3;
  const indices=new Uint8Array(count*4),weights=new Float32Array(count*4);
  for(let v=0;v<count;v++){
    const values=new Map();
    for(let s=0;s<4;s++){
      const at=v*4+s,w=model.sourceWeights[at],bone=mapping[model.sourceIndices[at]]??0;
      if(w>0)values.set(bone,(values.get(bone)||0)+w);
    }
    const top=[...values].sort((a,b)=>b[1]-a[1]).slice(0,4),sum=top.reduce((a,b)=>a+b[1],0);
    if(!sum){weights[v*4]=1;continue;}
    top.forEach(([bone,w],s)=>{indices[v*4+s]=bone;weights[v*4+s]=w/sum;});
  }
  return {indices,weights};
}
function referenceJoints(bones){
  const find=name=>bones.find(b=>b.name===name)?.position;
  const joints={};
  const put=(key,p)=>{if(p)joints[key]=[p[0],p[1],-p[2]];};
  put('hip',find('下半身')||find('センター'));
  put('supine',find('上半身'));put('chest',find('上半身2')||find('上半身２')||find('上半身'));
  put('neck',find('首'));put('head',find('頭'));
  for(const [jp,side] of [['左','Left'],['右','Right']]){
    const arm=find(jp+'腕'),elbow=find(jp+'ひじ')||find(jp+'肘');
    const wrist=find(jp+'手首');
    put(side+'Shoulder',arm||find(jp+'肩'));
    if(arm&&elbow)put(side+'UpperArm',arm.map((v,i)=>v+(elbow[i]-v)*0.28));
    put(side+'Elbow',elbow);put(side+'Wrist',wrist);
    put(side+'UpperLeg',find(jp+'足'));put(side+'Knee',find(jp+'ひざ')||find(jp+'膝'));
    put(side+'Ankle',find(jp+'足首'));
  }
  return joints;
}
function pad4(buffer, fill=0){const size=(4-buffer.length%4)%4;return size?Buffer.concat([buffer,Buffer.alloc(size,fill)]):buffer;}
function toGlb(model, root, output) {
  const binaryParts=[],bufferViews=[],accessors=[];let binaryLength=0;
  const addView=(data,target)=>{const padded=pad4(data);const bufferView={buffer:0,byteOffset:binaryLength,byteLength:data.length};if(target)bufferView.target=target;binaryParts.push(padded);binaryLength+=padded.length;bufferViews.push(bufferView);return bufferViews.length-1;};
  const addAccessor=(view,componentType,count,type,min,max)=>{const a={bufferView:view,componentType,count,type};if(min)a.min=min;if(max)a.max=max;accessors.push(a);return accessors.length-1;};
  // PMX uses a left-handed world axis while glTF is right-handed. Reflect Z
  // and reverse each triangle's winding so the model's front and normals face
  // the same way in the web viewer without swapping its left/right sides.
  const positions=new Float32Array(model.positions.length),normals=new Float32Array(model.normals.length);
  for(let i=0;i<model.positions.length;i+=3){positions[i]=model.positions[i];positions[i+1]=model.positions[i+1];positions[i+2]=-model.positions[i+2];}
  for(let i=0;i<model.normals.length;i+=3){normals[i]=model.normals[i];normals[i+1]=model.normals[i+1];normals[i+2]=-model.normals[i+2];}
  const indices=new Uint32Array(model.indices);
  for(let i=0;i<indices.length;i+=3){const swap=indices[i+1];indices[i+1]=indices[i+2];indices[i+2]=swap;}
  const positionBytes=Buffer.from(positions.buffer),normalBytes=Buffer.from(normals.buffer),uvBytes=Buffer.from(model.uvs.buffer,model.uvs.byteOffset,model.uvs.byteLength);
  const posMin=[Infinity,Infinity,Infinity],posMax=[-Infinity,-Infinity,-Infinity];for(let i=0;i<positions.length;i+=3)for(let k=0;k<3;k++){const n=positions[i+k];posMin[k]=Math.min(posMin[k],n);posMax[k]=Math.max(posMax[k],n);}
  const pos=addAccessor(addView(positionBytes,34962),5126,positions.length/3,'VEC3',posMin,posMax);
  const norm=addAccessor(addView(normalBytes,34962),5126,model.normals.length/3,'VEC3');
  const uv=addAccessor(addView(uvBytes,34962),5126,model.uvs.length/2,'VEC2');
  const reference=referenceAttributes(model);
  const referenceIndex=addAccessor(addView(Buffer.from(reference.indices.buffer),34962),5121,positions.length/3,'VEC4');
  const referenceWeight=addAccessor(addView(Buffer.from(reference.weights.buffer),34962),5126,positions.length/3,'VEC4');
  const useShort=model.positions.length/3<=65535,componentType=useShort?5123:5125;
  const imageIndexByFile=new Map(),images=[],imageAlphaByIndex=[],imageBlendByIndex=[],textures=[],materials=[];
  for(const material of model.materials){
    let texture=null;
    if(material.textureIndex>=0&&model.textures[material.textureIndex]){
      const textureFile=findTexture(root,model.textures[material.textureIndex]);
      if(textureFile){
        let imageIndex=imageIndexByFile.get(textureFile);
        if(imageIndex==null){const png=imageAsPng(textureFile),view=addView(png),alphaStats=pngAlphaStats(png);imageIndex=images.length;images.push({bufferView:view,mimeType:'image/png',name:path.basename(textureFile)});textures.push({source:imageIndex});imageAlphaByIndex[imageIndex]=alphaStats?.hasAlpha||false;imageBlendByIndex[imageIndex]=(alphaStats?.partialRatio||0)>0;imageIndexByFile.set(textureFile,imageIndex);}
        texture={index:imageIndex,hasAlpha:imageAlphaByIndex[imageIndex],needsBlend:imageBlendByIndex[imageIndex]};
      }
    }
    const pbr={baseColorFactor:material.diffuse,metallicFactor:0,roughnessFactor:Math.max(0.22,Math.min(1,Math.sqrt(2/(material.shininess+2))))};
    if(texture)pbr.baseColorTexture=texture;
    const m={name:material.name||`Material ${materials.length}`,pbrMetallicRoughness:pbr,doubleSided:Boolean(material.flags&1)};
    // PMX ambient color is discarded by a plain base-color conversion and
    // makes MMD models look washed-out or gray under a physically based viewer.
    // Reuse the diffuse image as a subtle emissive fill to preserve its color
    // in shadowed areas without changing the UV layout or flipping textures.
    const ambient=material.ambient.map(value=>Math.max(0,Math.min(1,value*0.35)));
    if(ambient.some(value=>value>0.001)){
      m.emissiveFactor=ambient;
      if(texture)m.emissiveTexture={index:texture.index};
    }
    if(material.diffuse[3]<0.999||texture?.needsBlend){m.alphaMode='BLEND';}
    else if(texture?.hasAlpha){m.alphaMode='MASK';m.alphaCutoff=0.5;}
    materials.push(m);
  }
  const primitives=[];let first=0;
  for(let m=0;m<model.materials.length;m++){
    const material=model.materials[m],slice=indices.subarray(first,first+material.surfaceIndexCount);first+=material.surfaceIndexCount;
    if(!slice.length)continue;
    const idx=useShort?Uint16Array.from(slice):slice;const idxBytes=Buffer.from(idx.buffer,idx.byteOffset,idx.byteLength);
    const indexAccessor=addAccessor(addView(idxBytes,34963),componentType,idx.length,'SCALAR',[0],[model.positions.length/3-1]);
    primitives.push({attributes:{POSITION:pos,NORMAL:norm,TEXCOORD_0:uv,_MMD_REFERENCE_INDEX:referenceIndex,_MMD_REFERENCE_WEIGHT:referenceWeight},indices:indexAccessor,material:m,mode:4});
  }
  if(first!==model.indices.length)throw new Error('PMXの材質ごとの面数合計がインデックス数と一致しません。');
  const bin=Buffer.concat(binaryParts,binaryLength);const json={asset:{version:'2.0',generator:'MMD PMX to static GLB'},scene:0,scenes:[{nodes:[0]}],nodes:[{name:model.modelName||'MMD Model',mesh:0}],meshes:[{name:model.modelName||'MMD Model',primitives}],materials,bufferViews,accessors,buffers:[{byteLength:bin.length}]};
  json.nodes[0].extras={mmdReferenceBones:referenceNames,mmdReferenceJoints:referenceJoints(model.bones)};
  if(images.length){json.images=images;json.textures=textures;json.samplers=[{magFilter:9729,minFilter:9987,wrapS:10497,wrapT:10497}];for(const t of json.textures)t.sampler=0;}
  let jsonBytes=pad4(Buffer.from(JSON.stringify(json)) ,0x20);const binBytes=pad4(bin);const totalLength=12+8+jsonBytes.length+8+binBytes.length;
  const header=Buffer.alloc(12);header.write('glTF',0);header.writeUInt32LE(2,4);header.writeUInt32LE(totalLength,8);
  const jsonHead=Buffer.alloc(8);jsonHead.writeUInt32LE(jsonBytes.length,0);jsonHead.writeUInt32LE(0x4e4f534a,4);
  const binHead=Buffer.alloc(8);binHead.writeUInt32LE(binBytes.length,0);binHead.writeUInt32LE(0x004e4942,4);
  fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,Buffer.concat([header,jsonHead,jsonBytes,binHead,binBytes]));
  return {vertices:model.positions.length/3,triangles:model.indices.length/3,materials:materials.length,textured:images.length,size:fs.statSync(output).size};
}
function main(){
  const input=process.argv[2],output=process.argv[3];if(!input||!output){console.error('Usage: node mmd-pmx-to-glb.cjs input.pmx output.glb');process.exit(2);}
  const model=parsePmx(input),result=toGlb(model,path.dirname(input),output);console.log(JSON.stringify({model:model.modelName,...result},null,2));
}
try{main();}catch(error){console.error(error.stack||error.message);process.exit(1);}
