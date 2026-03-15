import { extractEntities } from '../../src/extractor/entityExtractor';
import { tagTopics } from '../../src/extractor/topicTagger';

describe('Entity Extractor', () => {
  describe('project name extraction', () => {
    it('detects canonical project name from exact match', () => {
      const result = extractEntities('We discussed the Nabinagar BOP package today');
      expect(result.projectNames).toContain('Nabinagar');
    });

    it('resolves alias "Shimadri" to canonical "Simhadri"', () => {
      const result = extractEntities('Shimadri BOP extended by 10 days');
      expect(result.projectNames).toContain('Simhadri');
    });

    it('resolves alias "singharani" to canonical "Singareni"', () => {
      const result = extractEntities('Powemach is L1 in singharani BOP at 2800 Cr');
      expect(result.projectNames).toContain('Singareni');
    });

    it('resolves alias "podimudka" to canonical "Pudimadaka"', () => {
      const result = extractEntities('podimudka bid submitted yesterday');
      expect(result.projectNames).toContain('Pudimadaka');
    });

    it('detects multiple projects in one text', () => {
      const result = extractEntities(
        'Nabinagar and Gadarwara both have BOP packages under evaluation'
      );
      expect(result.projectNames).toContain('Nabinagar');
      expect(result.projectNames).toContain('Gadarwara');
    });
  });

  describe('company name extraction', () => {
    it('detects NTPC', () => {
      const result = extractEntities('NTPC floated a new BOP tender');
      expect(result.companyNames).toContain('NTPC');
    });

    it('detects DRA Infracon variant', () => {
      const result = extractEntities('DRA Infracon declared L1 at GSECL Ukai');
      expect(result.companyNames).toContain('DRA');
    });

    it('detects TKIL-Gaja JV', () => {
      const result = extractEntities('TKIL-Gaja JV won at 3820 Cr');
      expect(result.companyNames).toContain('TKIL');
    });

    it('detects TCE', () => {
      const result = extractEntities('TCE is handling pre-bid engineering for Nabinagar');
      expect(result.companyNames).toContain('TCE');
    });
  });

  describe('monetary value extraction', () => {
    it('extracts simple Cr value', () => {
      const result = extractEntities('L1 at 2800 Cr');
      expect(result.monetaryValues).toContain('2800 Cr');
    });

    it('extracts value with comma separator', () => {
      const result = extractEntities('project valued at 4,461 Cr');
      expect(result.monetaryValues).toContain('4461 Cr');
    });

    it('extracts Crore variant', () => {
      const result = extractEntities('estimated at 4000 Crore');
      expect(result.monetaryValues).toContain('4000 Cr');
    });

    it('extracts multiple values from text', () => {
      const result = extractEntities('L1 at 3820 Cr, L2 Tata Projects at 4078 Cr');
      expect(result.monetaryValues).toContain('3820 Cr');
      expect(result.monetaryValues).toContain('4078 Cr');
    });

    it('returns empty array when no monetary value present', () => {
      const result = extractEntities('Let us discuss the scope tomorrow');
      expect(result.monetaryValues).toHaveLength(0);
    });
  });
});

describe('Topic Tagger', () => {
  it('tags BOP topic', () => {
    const tags = tagTopics('The BOP package for NTPC is live');
    expect(tags).toContain('BOP');
  });

  it('tags BID_RESULT topic', () => {
    const tags = tagTopics('DRA declared L1 at 4461 Cr');
    expect(tags).toContain('BID_RESULT');
  });

  it('tags DEADLINE_CHANGE topic', () => {
    const tags = tagTopics('Submission date has been extended to July 15');
    expect(tags).toContain('DEADLINE_CHANGE');
  });

  it('tags QUALIFICATION topic', () => {
    const tags = tagTopics('PQ criteria requires 720 Cr annual turnover');
    expect(tags).toContain('QUALIFICATION');
  });

  it('tags PRE_BID topic', () => {
    const tags = tagTopics('Pre-bid meeting scheduled for next week');
    expect(tags).toContain('PRE_BID');
  });

  it('tags CONSORTIUM topic', () => {
    const tags = tagTopics('Consortium agreement needs to be revised per NTPC');
    expect(tags).toContain('CONSORTIUM');
  });

  it('returns multiple tags for a single text', () => {
    const tags = tagTopics('BOP pre-bid meeting extended; PQ criteria shared');
    expect(tags).toContain('BOP');
    expect(tags).toContain('PRE_BID');
    expect(tags).toContain('DEADLINE_CHANGE');
    expect(tags).toContain('QUALIFICATION');
  });

  it('returns empty array for unrelated text', () => {
    const tags = tagTopics('Good morning everyone');
    expect(tags).toHaveLength(0);
  });
});
