import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../t.const';

@Component({
  selector: 'heatmap-legend',
  standalone: true,
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="heatmap-legend">
      <span>{{ T.HEATMAP.LEGEND_LESS | translate }}</span>
      <div class="legend-item level-0"></div>
      <div class="legend-item level-1"></div>
      <div class="legend-item level-2"></div>
      <div class="legend-item level-3"></div>
      <div class="legend-item level-4"></div>
      <span>{{ T.HEATMAP.LEGEND_MORE | translate }}</span>
    </div>
  `,
  styleUrl: './heatmap-legend.component.scss',
})
export class HeatmapLegendComponent {
  readonly T = T;
}
