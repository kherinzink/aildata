import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Platform } from 'react-native';
import { useTheme, useThemedStyles } from '../theme/ThemeContext';

export interface CountryDataPoint {
  country: string;
  count: number;
  percentage: number;
}

interface WorldHeatMapProps {
  data: CountryDataPoint[];
  height?: number;
  scopeLabel?: string;
  totalCount?: number;
}

const COUNTRY_ALIASES: Record<string, string[]> = {
  'united states of america': ['usa', 'united states', 'us', 'u.s.', 'u.s.a.'],
  'dominican republic': ['dominican republic', 'dominican rep.', 'dom. rep.', 'dr'],
  'dominican rep.': ['dominican republic', 'dominican rep.', 'dom. rep.', 'dr'],
  'el salvador': ['el salvador', 'salvador'],
  'mexico': ['mexico', 'méxico'],
  'guatemala': ['guatemala'],
  'honduras': ['honduras'],
  'nicaragua': ['nicaragua'],
  'colombia': ['colombia'],
  'venezuela': ['venezuela'],
  'ecuador': ['ecuador'],
  'peru': ['peru', 'perú'],
  'brazil': ['brazil', 'brasil'],
  'cuba': ['cuba'],
  'haiti': ['haiti', 'haïti'],
  'jamaica': ['jamaica'],
  'canada': ['canada'],
  'united kingdom': ['uk', 'united kingdom', 'great britain', 'britain', 'england'],
  'russia': ['russia', 'russian federation'],
  'south korea': ['south korea', 'korea, south', 'republic of korea', 'korea'],
  'china': ['china', "people's republic of china", 'prc'],
  'india': ['india'],
  'myanmar': ['myanmar', 'burma'],
  'turkey': ['turkey', 'türkiye', 'turkiye'],
  'vietnam': ['vietnam', 'viet nam'],
  'democratic republic of the congo': ['drc', 'dr congo', 'dem. rep. congo', 'congo-kinshasa'],
  'trinidad and tobago': ['trinidad', 'trinidad & tobago', 't&t'],
};

// 8-step red ramp (pale pink -> near-black maroon) for wide contrast.
const HEAT_SHADES = ['#fee2e2', '#fecaca', '#fca5a5', '#f87171', '#ef4444', '#dc2626', '#b91c1c', '#7f1d1d'];
const NO_DATA_COLOR = '#f1f5f9';

// Square-root scaling spreads the shades so one dominant country doesn't push every other
// country into the lightest band.
function heatBandIndex(count: number, max: number): number {
  const ratio = Math.min(Math.max(count / Math.max(max, 1), 0), 1);
  return Math.min(HEAT_SHADES.length - 1, Math.floor(Math.sqrt(ratio) * HEAT_SHADES.length));
}

// Count range covered by each shade for the legend (empty bands are omitted).
function buildLegendBands(max: number): { color: string; label: string }[] {
  const ranges: { lo: number; hi: number }[] = HEAT_SHADES.map(() => ({ lo: Infinity, hi: -Infinity }));
  for (let c = 1; c <= max; c++) {
    const r = ranges[heatBandIndex(c, max)];
    if (c < r.lo) r.lo = c;
    if (c > r.hi) r.hi = c;
  }
  const bands: { color: string; label: string }[] = [];
  ranges.forEach((r, i) => {
    if (r.hi < r.lo) return;
    bands.push({ color: HEAT_SHADES[i], label: r.lo === r.hi ? `${r.lo}` : `${r.lo}–${r.hi}` });
  });
  return bands;
}

export function WorldHeatMap({ data, height = 350, scopeLabel = 'total', totalCount }: WorldHeatMapProps) {
  const { theme, isDark } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const mapRef = useRef<any>(null);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const [selectedCountry, setSelectedCountry] = useState<CountryDataPoint | null>(null);
  const [loadingMap, setLoadingMap] = useState<boolean>(true);
  const [legendMax, setLegendMax] = useState<number>(0);

  // Merge any duplicate/case-variant country entries by summing counts rather than overwriting
  const dataMap = new Map<string, { country: string; count: number }>();
  let summedAllCounts = 0;
  for (const d of data || []) {
    const key = String(d.country || '').toLowerCase().trim();
    if (!key) continue;
    summedAllCounts += d.count;
    const prev = dataMap.get(key);
    if (prev) {
      prev.count += d.count;
    } else {
      dataMap.set(key, { country: d.country, count: d.count });
    }
  }

  const denominator = Math.max(totalCount ?? summedAllCounts, 1);

  const matchCountryData = (feature: any): CountryDataPoint | undefined => {
    const displayName = feature.properties?.ADMIN || feature.properties?.name || 'Unknown';
    const admin = String(feature.properties?.ADMIN || '').toLowerCase().trim();
    const shortName = String(feature.properties?.name || '').toLowerCase().trim();
    const iso2 = String(feature.properties?.ISO_A2 || '').toLowerCase().trim();
    const iso3 = String(feature.properties?.ISO_A3 || '').toLowerCase().trim();

    const candidateKeys = new Set<string>();
    for (const c of [admin, shortName, iso2, iso3]) {
      if (c && c !== '-99') candidateKeys.add(c);
    }
    for (const alias of [...(COUNTRY_ALIASES[admin] || []), ...(COUNTRY_ALIASES[shortName] || [])]) {
      candidateKeys.add(alias);
    }

    let mergedCount = 0;
    let matchedLabel: string | null = null;
    for (const key of candidateKeys) {
      const entry = dataMap.get(key);
      if (entry) {
        mergedCount += entry.count;
        if (!matchedLabel) matchedLabel = entry.country;
      }
    }

    if (mergedCount <= 0) return undefined;
    return {
      country: matchedLabel || displayName,
      count: mergedCount,
      percentage: Number(((mergedCount / denominator) * 100).toFixed(1)),
    };
  };

  useEffect(() => {
    setSelectedCountry(null);
    if (Platform.OS !== 'web') {
      setLoadingMap(false);
      return;
    }

    let leafletMap: any = null;

    try {
      const L = require('leaflet');
      // Bundle Leaflet CSS locally (no external CDN request)
      require('leaflet/dist/leaflet.css');
      // Bundle simplified Natural Earth 110m country boundaries locally (no external GeoJSON fetch)
      const geojson = require('../assets/worldCountries.json');

      // Scale heat ramp strictly against mapped countries (excluding 'Unknown' / 'Other')
      let maxMappedCount = 1;
      for (const feature of geojson.features || []) {
        const matched = matchCountryData(feature);
        if (matched && matched.count > maxMappedCount) {
          maxMappedCount = matched.count;
        }
      }

      const anyMapped = (geojson.features || []).some((f: any) => !!matchCountryData(f));
      setLegendMax(anyMapped ? maxMappedCount : 0);

      const getHeatColor = (count: number) => {
        if (!count || count === 0) return theme.mapNoData;
        return HEAT_SHADES[heatBandIndex(count, maxMappedCount)];
      };

      if (mapContainerRef.current && !mapRef.current) {
        leafletMap = L.map(mapContainerRef.current, {
          center: [20, -20],
          zoom: 2,
          minZoom: 1,
          maxZoom: 6,
          attributionControl: false,
          maxBounds: [[-70, -180], [85, 180]],
          maxBoundsViscosity: 1.0,
        });
        leafletMap.getContainer().style.background = theme.mapOcean;

        mapRef.current = leafletMap;

        const geoLayer = L.geoJson(geojson, {
          style: (feature: any) => {
            const matched = matchCountryData(feature);
            const count = matched ? matched.count : 0;
            const fillColor = getHeatColor(count);

            return {
              fillColor,
              weight: 0.8,
              opacity: 1,
              color: theme.mapBorder,
              fillOpacity: count > 0 ? 0.9 : 1,
            };
          },
          onEachFeature: (feature: any, layer: any) => {
            const displayName = feature.properties?.ADMIN || feature.properties?.name || 'Unknown';
            const matched = matchCountryData(feature);

            // Hover tooltip (follows the cursor) with country name and detainee count
            const tip = document.createElement('div');
            const nameEl = document.createElement('strong');
            nameEl.textContent = matched ? matched.country : displayName;
            const detailEl = document.createElement('div');
            detailEl.textContent = matched
              ? `${matched.count} detainee${matched.count === 1 ? '' : 's'} (${matched.percentage}% of ${scopeLabel})`
              : '0 detainees';
            tip.appendChild(nameEl);
            tip.appendChild(detailEl);
            layer.bindTooltip(tip, { sticky: true, direction: 'top', opacity: 0.95 });

            layer.on({
              mouseover: (e: any) => {
                const l = e.target;
                l.setStyle({
                  weight: 1.5,
                  color: theme.mapHoverBorder,
                  fillOpacity: 0.95,
                });
                l.bringToFront();
              },
              mouseout: (e: any) => {
                geoLayer.resetStyle(e.target);
              },
              click: () => {
                if (matched) {
                  setSelectedCountry(matched);
                } else {
                  setSelectedCountry({ country: displayName, count: 0, percentage: 0 });
                }
              },
            });
          },
        }).addTo(leafletMap);

        setLoadingMap(false);
      }
    } catch (err) {
      console.warn('Leaflet initialization error', err);
      setLoadingMap(false);
    }

    return () => {
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
    };
  }, [data, totalCount, scopeLabel, isDark]);

  if (Platform.OS !== 'web') {
    return (
      <View style={[styles.fallbackContainer, { height }]}>
        <Text style={styles.fallbackText}>Interactive Leaflet Choropleth map is optimized for Web Dashboard view.</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={[styles.mapContainer, { height }]} ref={mapContainerRef as any}>
        {loadingMap && (
          <View style={styles.loadingOverlay}>
            <Text style={styles.loadingText}>Loading GIS world boundaries...</Text>
          </View>
        )}
      </View>

      {/* Footer Legend & Selection Details */}
      <View style={styles.footerRow}>
        <View style={styles.legendContainer}>
          <Text style={styles.legendTitle}>Custody Density (detainees per country):</Text>
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ width: '14px', height: '12px', backgroundColor: theme.mapNoData, border: `1px solid ${theme.borderMuted}`, borderRadius: '2px', display: 'inline-block' }}></span>
              <span style={{ fontSize: '11px', color: theme.textMuted }}>0</span>
            </div>
            {buildLegendBands(legendMax).map(b => (
              <div key={b.color} style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <span style={{ width: '14px', height: '12px', backgroundColor: b.color, borderRadius: '2px', display: 'inline-block' }}></span>
                <span style={{ fontSize: '11px', color: theme.textMuted }}>{b.label}</span>
              </div>
            ))}
          </div>
        </View>

        {selectedCountry ? (
          <View style={styles.selectedBanner}>
            <Text style={styles.selectedTitle}>{selectedCountry.country}</Text>
            <Text style={styles.selectedText}>
              {selectedCountry.count} detainees ({selectedCountry.percentage}% of {scopeLabel})
            </Text>
          </View>
        ) : (
          <Text style={styles.hintText}>Click any country on the map for details</Text>
        )}
      </View>
    </View>
  );
}

const baseStyles = StyleSheet.create({
  container: {
    width: '100%',
    marginVertical: 4,
  },
  mapContainer: {
    width: '100%',
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#e0f2fe',
    zIndex: 1,
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: '#f8fafc',
    opacity: 0.9,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 10,
  },
  loadingText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#475569',
  },
  fallbackContainer: {
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 20,
  },
  fallbackText: {
    color: '#64748b',
    fontSize: 13,
    textAlign: 'center',
  },
  footerRow: {
    flexWrap: 'wrap',
    gap: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 10,
    paddingHorizontal: 4,
  },
  legendContainer: {
    flexWrap: 'wrap',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  legendTitle: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748b',
  },
  selectedBanner: {
    backgroundColor: '#fef2f2',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#fecaca',
  },
  selectedTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#991b1b',
  },
  selectedText: {
    fontSize: 11,
    color: '#dc2626',
    fontWeight: '500',
  },
  hintText: {
    fontSize: 11,
    color: '#94a3b8',
    fontStyle: 'italic',
  },
});
