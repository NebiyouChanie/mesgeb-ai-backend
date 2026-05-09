import { Test, TestingModule } from '@nestjs/testing';
import { RerankerService, RetrievedChunk } from './reranker.service';
import { AppConfigService } from '../../config/config.service';

// Mock the entire cohere-ai module so no real HTTP calls are made
jest.mock('cohere-ai', () => ({
  CohereClient: jest.fn(),
}));

import { CohereClient } from 'cohere-ai';

const MockedCohereClient = CohereClient as jest.MockedClass<typeof CohereClient>;

const makeChunk = (content: string, score = 0.9): RetrievedChunk => ({
  content,
  filename: 'test.pdf',
  pageNumber: 1,
  score,
  docId: 'doc-1',
});

const makeConfig = (overrides: Partial<AppConfigService> = {}): Partial<AppConfigService> => ({
  cohereEnabled:     true,
  cohereApiKey:      'test-api-key',
  cohereRerankModel: 'rerank-multilingual-v3.0',
  rerankerMinScore:  0.3,
  ...overrides,
});

describe('RerankerService', () => {
  let service: RerankerService;
  let mockRerank: jest.Mock;

  beforeEach(async () => {
    mockRerank = jest.fn();
    MockedCohereClient.mockImplementation(() => ({
      rerank: mockRerank,
    }) as unknown as CohereClient);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RerankerService,
        { provide: AppConfigService, useValue: makeConfig() },
      ],
    }).compile();

    service = module.get<RerankerService>(RerankerService);
  });

  afterEach(() => jest.clearAllMocks());

  // ─── bypass conditions ────────────────────────────────────────────────────

  it('returns chunks unchanged when COHERE_ENABLED is false', async () => {
    const module = await Test.createTestingModule({
      providers: [
        RerankerService,
        { provide: AppConfigService, useValue: makeConfig({ cohereEnabled: false }) },
      ],
    }).compile();
    const svc = module.get<RerankerService>(RerankerService);
    const chunks = [makeChunk('chunk A'), makeChunk('chunk B')];

    const result = await svc.rerank('question', chunks);

    expect(result).toBe(chunks);
    expect(MockedCohereClient).not.toHaveBeenCalled();
  });

  it('returns chunks unchanged when COHERE_API_KEY is missing', async () => {
    const module = await Test.createTestingModule({
      providers: [
        RerankerService,
        { provide: AppConfigService, useValue: makeConfig({ cohereApiKey: undefined }) },
      ],
    }).compile();
    const svc = module.get<RerankerService>(RerankerService);
    const chunks = [makeChunk('chunk A')];

    const result = await svc.rerank('question', chunks);

    expect(result).toBe(chunks);
    expect(MockedCohereClient).not.toHaveBeenCalled();
  });

  it('returns empty array unchanged when chunks is empty', async () => {
    const result = await service.rerank('question', []);

    expect(result).toEqual([]);
    expect(MockedCohereClient).not.toHaveBeenCalled();
  });

  // ─── reranking logic ─────────────────────────────────────────────────────

  it('calls Cohere with the question and chunk contents', async () => {
    const chunks = [makeChunk('oil spillage'), makeChunk('hydraulic systems')];
    mockRerank.mockResolvedValue({
      results: [
        { index: 0, relevanceScore: 0.95 },
        { index: 1, relevanceScore: 0.21 },
      ],
    });

    await service.rerank('How to handle oil spillage?', chunks);

    expect(MockedCohereClient).toHaveBeenCalledWith({ token: 'test-api-key' });
    expect(mockRerank).toHaveBeenCalledWith({
      model:     'rerank-multilingual-v3.0',
      query:     'How to handle oil spillage?',
      documents: ['oil spillage', 'hydraulic systems'],
      topN:      2,
    });
  });

  it('returns chunks in re-ranked order with updated scores', async () => {
    const chunks = [makeChunk('hydraulic systems'), makeChunk('oil spillage cleanup')];
    mockRerank.mockResolvedValue({
      results: [
        { index: 1, relevanceScore: 0.97 },  // oil spillage cleanup promoted
        { index: 0, relevanceScore: 0.21 },  // hydraulic systems demoted
      ],
    });

    const result = await service.rerank('oil spillage', chunks);

    expect(result[0].content).toBe('oil spillage cleanup');
    expect(result[0].score).toBe(0.97);
  });

  it('filters out chunks below the 0.3 relevance threshold', async () => {
    const chunks = [makeChunk('A'), makeChunk('B'), makeChunk('C')];
    mockRerank.mockResolvedValue({
      results: [
        { index: 0, relevanceScore: 0.85 },
        { index: 1, relevanceScore: 0.55 },
        { index: 2, relevanceScore: 0.10 },  // below threshold
      ],
    });

    const result = await service.rerank('question', chunks);

    expect(result).toHaveLength(2);
    expect(result.map((c) => c.content)).toEqual(['A', 'B']);
  });

  it('returns an empty array when every score is below threshold', async () => {
    // Per CITATION_IMPLEMENTATION_PLAN §4.2 the old `slice(0, 1)` fallback
    // was removed: an empty result is the correct signal that the corpus
    // has no good answer for the query.
    const chunks = [makeChunk('A'), makeChunk('B')];
    mockRerank.mockResolvedValue({
      results: [
        { index: 0, relevanceScore: 0.15 },
        { index: 1, relevanceScore: 0.05 },
      ],
    });

    const result = await service.rerank('question', chunks);

    expect(result).toHaveLength(0);
  });

  it('preserves all chunk metadata (filename, pageNumber) after reranking', async () => {
    const chunks: RetrievedChunk[] = [
      { content: 'first',  filename: 'doc1.pdf', pageNumber: 3, score: 0.8, docId: 'doc-1' },
      { content: 'second', filename: 'doc2.pdf', pageNumber: 7, score: 0.6, docId: 'doc-2' },
    ];
    mockRerank.mockResolvedValue({
      results: [
        { index: 1, relevanceScore: 0.99 },
        { index: 0, relevanceScore: 0.45 },
      ],
    });

    const result = await service.rerank('question', chunks);

    expect(result[0]).toMatchObject({ content: 'second', filename: 'doc2.pdf', pageNumber: 7, score: 0.99 });
    expect(result[1]).toMatchObject({ content: 'first',  filename: 'doc1.pdf', pageNumber: 3, score: 0.45 });
  });
});
