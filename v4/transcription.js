'use strict';
const {z} = require('zod');
const pipeline = require('./proofread');

// The client transcribes a permitted synthetic PDF. Never dereference a file or URL.
const dimension = z.number().positive().max(20000);
const region = z.object({
  bbox: z.array(z.number().nonnegative()).length(4).optional(),
  text: z.string().max(16000),
  advertiser_candidate: z.string().max(256).optional()
}).strict();
const input = {
  page_count: pipeline.input.page_count,
  document_id: pipeline.input.document_id,
  reviewedAt: pipeline.input.reviewedAt,
  publication_date: pipeline.input.publication_date,
  synthetic: z.literal(true),
  pages: z.array(z.object({
    page: z.number().int().positive(), width_pt: dimension, height_pt: dimension,
    regions: z.array(region).max(100)
  }).strict()).min(1).max(50)
};

function prepare(raw) {
  if (Buffer.byteLength(JSON.stringify(raw)) > 256*1024) throw Error('payload_limit');
  const {document_id,reviewedAt,publication_date,pages,page_count} = z.object(input).strict().parse(raw);
  const slots = [], seen = new Set();
  for (const {page,width_pt,height_pt,regions} of pages) {
    if (seen.has(page)) throw Error('duplicate_page');
    seen.add(page);
    // Even pages without legible regions get a review entry.
    for (const [index,r] of (regions.length ? regions : [{text:''}]).entries()) {
      const bbox = r.bbox ?? [0,0,width_pt,height_pt];
      if (bbox[2] > width_pt || bbox[3] > height_pt) throw Error('out_of_page');
      const flags = ['unverified_transcription'];
      if (!r.bbox) flags.push('page_only_location');
      if (!r.text.trim()) flags.push('unreadable');
      if (!r.advertiser_candidate?.trim()) flags.push('unknown_advertiser');
      slots.push({slot_id:`P${page}-R${index+1}`, page, bbox, advertiser:r.advertiser_candidate || '',
        original_text:r.text, review:'candidate', flags, ocr_text:null, extraction_confidence:null});
    }
  }
  const review = {page_count,document_id,reviewedAt,...(publication_date!==undefined?{publication_date}:{}),slots,facts:[],edits:[]};
  // Validate downstream limits and geometry before handing the draft to ChatGPT.
  pipeline.proofread(review);
  return review;
}
module.exports = {input, prepare};
