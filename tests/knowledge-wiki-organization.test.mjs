import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { build } from 'esbuild';
const bundle = await build({entryPoints:['plugins/extensions/knowledge-wiki/repository.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {KnowledgeRepository} = await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const op = () => randomUUID();
const source = repo => repo.importSource({operationId:op(),title:'Synthetic',name:'evidence.txt',mimeType:'text/plain',text:'verifiable source'});
const extract = (repo,s) => repo.extract({operationId:op(),sourceVersionId:s.id,action:'run'});
const queue = repo => repo.organizationQueue({offset:0,limit:20,state:'all'});
const prepare = repo => repo.organizationBatch({action:'prepare',operationId:op(),rulesText:'Preserve citations.'});
const anchor = (repo,s,e) => repo.read({kind:'source',id:s.id,extractionId:e.id,offset:0,limit:20}).anchors[0];
const binding = (batch,coveredRefs=batch.sourceRefs) => ({batchId:batch.id,manifestHash:batch.manifestHash,coveredRefs});
const noChange = (repo,batch,ids,coveredRefs) => repo.stage({operationId:op(),baseRevision:batch.baseRevision,organization:binding(batch,coveredRefs),payload:{pages:[],relations:[],resolution:{kind:'no_change',reason:'Already represented by existing knowledge.',anchorIds:ids}}});
const apply = (repo,c,operationId=op())=>repo.apply({operationId,candidateId:c.id,contentHash:c.contentHash,baseRevision:c.baseRevision});

test('organization: queue, fixed evidence, no-change and late extraction survive restart',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'wiki-organization-')); let repo=new KnowledgeRepository(dir);
 try {
  const s=source(repo); assert.equal(queue(repo).awaitingExtraction,1); assert.throws(()=>prepare(repo),e=>e.code==='NOT_FOUND');
  const e1=extract(repo,s).extraction; const a=anchor(repo,s,e1); assert.equal(queue(repo).ready,1);
  const batch=prepare(repo); assert.equal(queue(repo).items[0].state,'in_batch'); assert.equal(prepare(repo).id,batch.id);
  repo.close();repo=new KnowledgeRepository(dir); assert.equal(repo.organizationBatch({action:'read',id:batch.id}).manifestHash,batch.manifestHash);
  const e2=extract(repo,s).extraction; assert.notEqual(e1.id,e2.id); assert.equal(queue(repo).ready,1);
  const c=noChange(repo,batch,[a.id]); assert.equal(noChange(repo,batch,[a.id]).id,c.id);
  assert.throws(()=>repo.stage({operationId:op(),baseRevision:batch.baseRevision,organization:binding(batch),payload:{pages:[],relations:[],resolution:{kind:'no_change',reason:'Different',anchorIds:[a.id]}}}),e=>e.code==='CONFLICT');
  const revision=repo.library().revision, operationId=op(), result=apply(repo,c,operationId);assert.equal(result.revision,revision);assert.deepEqual(result.pages,[]);assert.deepEqual(apply(repo,c,operationId),result);
  assert.equal(queue(repo).ready,1);assert.equal(queue(repo).activeBatch,undefined); assert.equal(queue(repo).items[0].extraction.id,e2.id);
  assert.equal(repo.organizationBatch({action:'read',id:batch.id}).status,'applied');
 } finally {repo.close();await rm(dir,{recursive:true,force:true});}
});

test('organization: shared active batch, coverage validation, cancellation and transactional guard',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'wiki-organization-cas-'));const repo=new KnowledgeRepository(dir),other=new KnowledgeRepository(dir);
 try {
  const s1=source(repo),s2=source(repo),e1=extract(repo,s1).extraction,e2=extract(repo,s2).extraction;
  const a1=anchor(repo,s1,e1),a2=anchor(repo,s2,e2),batch=prepare(repo); assert.equal(prepare(other).id,batch.id);
  assert.throws(()=>noChange(repo,batch,[a1.id]),e=>e.code==='INVALID_INPUT');
  const c=noChange(repo,batch,[a1.id],[{sourceVersionId:s1.id,extractionId:e1.id}]);
  const before=repo.library();let guards=0;assert.throws(()=>repo.apply({operationId:op(),candidateId:c.id,contentHash:c.contentHash,baseRevision:c.baseRevision},()=>{if(++guards===3)throw Error('cancelled');}),/cancelled/); assert.deepEqual(repo.library(),before);
  const staged=repo.organizationBatch({action:'read',id:batch.id});
  assert.throws(()=>repo.organizationBatch({action:'cancel',operationId:op(),id:batch.id,expectedRevision:1}),e=>e.code==='CONFLICT');
  repo.organizationBatch({action:'cancel',operationId:op(),id:batch.id,expectedRevision:staged.revision});
  assert.equal(repo.read({kind:'candidate',id:c.id,offset:0,limit:20}).status,'cancelled'); assert.throws(()=>apply(repo,c),e=>e.code==='CONFLICT'); assert.equal(queue(repo).ready,2);
  const next=prepare(repo),partial=noChange(repo,next,[a2.id],[{sourceVersionId:s2.id,extractionId:e2.id}]);apply(repo,partial);assert.equal(queue(repo).ready,1); assert.equal(queue(repo).items[0].source.id,s1.id);
 } finally {other.close();repo.close();await rm(dir,{recursive:true,force:true});}
});


test('organization: normal Wiki candidate applies exact coverage and preserves P0 hashing',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'wiki-organization-pages-'));const repo=new KnowledgeRepository(dir);
 try {
  const s=source(repo),e=extract(repo,s).extraction,a=anchor(repo,s,e),batch=prepare(repo);
  const payload={pages:[{id:op(),expectedRevision:0,title:'Organized topic',markdown:'Evidence-backed topic.',tags:[],citationIds:[a.id]}],relations:[]};
  const c=repo.stage({operationId:op(),baseRevision:batch.baseRevision,organization:binding(batch),payload});
  assert.equal(repo.overview().candidates[0].organization.batchId,batch.id);
  const result=apply(repo,c);assert.equal(result.revision,1);assert.equal(result.pages.length,1);assert.equal(queue(repo).items.length,0);
  const legacy=repo.stage({operationId:op(),baseRevision:1,payload:{...payload,pages:[{...payload.pages[0],id:op(),expectedRevision:0}]}});
  const {createHash}=await import('node:crypto');assert.equal(legacy.contentHash,createHash('sha256').update(JSON.stringify(legacy.payload)).digest('hex'));
 } finally {repo.close();await rm(dir,{recursive:true,force:true});}
});


test('organization: large parser diagnostics cannot stall queue pagination or automatic preparation',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'wiki-organization-warnings-'));const repo=new KnowledgeRepository(dir);
 try {
  const s=source(repo);repo.extract({operationId:op(),sourceVersionId:s.id,action:'attach',extraction:{status:'partial',method:'host',methodVersion:'1',warnings:Array(20).fill('\0'.repeat(500)),blocks:[{id:'b',text:'Actual evidence',locator:{kind:'text',startLine:1,endLine:1}}]}});
  const view=queue(repo);assert.equal(view.items.length,1);assert.equal(view.hasMore,false);assert.equal(view.ready,1);assert.ok(Buffer.byteLength(JSON.stringify(view))<80*1024);
  assert.equal(repo.read({kind:'source',id:s.id,offset:0,limit:20}).extraction.warnings.length,20);
  assert.equal(prepare(repo).sourceRefs[0].sourceVersionId,s.id);
 }finally{repo.close();await rm(dir,{recursive:true,force:true});}
});
