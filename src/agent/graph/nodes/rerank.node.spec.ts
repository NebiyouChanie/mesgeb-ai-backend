import { createRerankNode } from './rerank.node';
import { RerankerService } from '../../../shared/reranker/reranker.service';
import { AgentState, RetrievedChunk } from '../state';

const makeChunk = (content: string): RetrievedChunk => ({
  content,
  filename: 'doc.pdf',
  pageNumber: 1,
  score: 0.8,
});

const makeState = (overrides: Partial<AgentState> = {}): AgentState => ({
  question:          'test question',
  questionVector:    [],
  history:           [],
  retrievedChunks:   [],
  chunksAreRelevant: false,
  answer:            '',
  sources:           [],
  retryCount:        0,
  allowedFileIds:    [],
  ...overrides,
});

describe('createRerankNode', () => {
  let mockRerankerService: jest.Mocked<Pick<RerankerService, 'rerank'>>;
  let rerankNode: (state: AgentState) => Promise<Partial<AgentState>>;

  beforeEach(() => {
    mockRerankerService = { rerank: jest.fn() };
    rerankNode = createRerankNode(mockRerankerService as unknown as RerankerService);
  });

  it('returns empty object when retrievedChunks is empty', async () => {
    const state = makeState({ retrievedChunks: [] });

    const result = await rerankNode(state);

    expect(result).toEqual({});
    expect(mockRerankerService.rerank).not.toHaveBeenCalled();
  });

  it('calls rerankerService.rerank with the question and chunks', async () => {
    const chunks = [makeChunk('chunk A'), makeChunk('chunk B')];
    mockRerankerService.rerank.mockResolvedValue(chunks);
    const state = makeState({ question: 'what is the oil policy?', retrievedChunks: chunks });

    await rerankNode(state);

    expect(mockRerankerService.rerank).toHaveBeenCalledWith('what is the oil policy?', chunks);
  });

  it('returns the reranked chunks as retrievedChunks', async () => {
    const original  = [makeChunk('A'), makeChunk('B')];
    const reranked  = [makeChunk('B'), makeChunk('A')];
    mockRerankerService.rerank.mockResolvedValue(reranked);
    const state = makeState({ retrievedChunks: original });

    const result = await rerankNode(state);

    expect(result).toEqual({ retrievedChunks: reranked });
  });

  it('does not mutate the original state', async () => {
    const chunks = [makeChunk('A')];
    mockRerankerService.rerank.mockResolvedValue([makeChunk('A-reranked')]);
    const state = makeState({ retrievedChunks: chunks });

    await rerankNode(state);

    expect(state.retrievedChunks).toBe(chunks);
  });
});
