import { ToolMessage } from '@langchain/core/messages';
import { DynamicStructuredTool, tool } from '@langchain/core/tools';
import { Injectable, Logger } from '@nestjs/common';
import { RunnableConfig } from '@langchain/core/runnables';
import { z } from 'zod';

import { AnswerSource, ChartConfig } from '../state';

const PlotChartSchema = z.object({
  type: z.enum(['line', 'bar', 'pie']).describe('The chart type to render.'),
  title: z.string().optional().describe('Optional title displayed above the chart.'),
  labels: z
    .array(z.string())
    .min(1)
    .describe('Category labels for the x-axis (or pie slices).'),
  datasets: z
    .array(
      z.object({
        label: z.string().describe('Name of this data series.'),
        data: z.array(z.number()).min(1).describe('Numeric values for each label.'),
        backgroundColor: z
          .union([z.string(), z.array(z.string())])
          .optional()
          .describe('Fill color(s) for bars/slices. Omit to use defaults.'),
        borderColor: z
          .union([z.string(), z.array(z.string())])
          .optional()
          .describe('Border color(s). Omit to use defaults.'),
      }),
    )
    .min(1)
    .describe('One or more data series. Each must have the same number of values as labels.'),
  options: z
    .object({
      responsive: z.boolean().optional(),
      scales: z
        .object({
          x: z
            .object({
              display: z.boolean().optional(),
              title: z
                .object({ display: z.boolean().optional(), text: z.string().optional() })
                .optional(),
            })
            .optional(),
          y: z
            .object({
              display: z.boolean().optional(),
              title: z
                .object({ display: z.boolean().optional(), text: z.string().optional() })
                .optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

export type PlotChartInput = z.infer<typeof PlotChartSchema>;

export interface PlotChartHandlerResult {
  toolMessage: ToolMessage;
  sources: AnswerSource[];
  charts: ChartConfig[];
}

@Injectable()
export class PlotChartTool {
  private readonly logger = new Logger(PlotChartTool.name);

  /**
   * The LangChain tool definition bound to the LLM in the generalist node.
   * The dummy handler is intentional — actual execution is done by handle().
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tool: DynamicStructuredTool = tool(
    async (): Promise<string> => {
      this.logger.warn('plot_chart tool invoked directly — should be called via handle()');
      return '';
    },
    {
      name: 'plot_chart',
      description:
        'Render a bar, line, or pie chart inline in the chat when the user asks to visualize ' +
        'numeric data or report results. Provide labels and one or more datasets with numeric values. ' +
        'Use this when the user explicitly asks for a chart, graph, or visualization of numbers.',
      schema: PlotChartSchema,
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) as unknown as DynamicStructuredTool;

  async handle(
    input: PlotChartInput,
    toolCallId: string,
    _config: RunnableConfig,
  ): Promise<PlotChartHandlerResult> {
    this.logger.debug(
      `plot_chart: type=${input.type}, labels=${input.labels.length}, datasets=${input.datasets.length}`,
    );

    const chartConfig: ChartConfig = {
      type: input.type,
      title: input.title,
      labels: input.labels,
      datasets: input.datasets,
      options: input.options,
    };

    return {
      toolMessage: new ToolMessage({
        tool_call_id: toolCallId,
        content: `A "${input.type}" chart has been generated and is displayed to the user. Do not reproduce the data as ASCII art or a table — the chart is already visible.`,
      }),
      sources: [],
      charts: [chartConfig],
    };
  }
}
