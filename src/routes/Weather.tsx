import { FormEvent, useEffect, useRef, useState } from 'react';
import { EmptyState } from '@/components/EmptyState';
import { MetricCard, PageHeader, Panel, Pill } from '@/components/app-ui';
import {
  loadWeatherForecast,
  searchWeatherLocations,
  type WeatherForecast,
  type WeatherLocationResult,
} from '@/lib/weather';

type WeatherState =
  | { status: 'idle' | 'loading'; forecast?: WeatherForecast; error?: string }
  | { status: 'ready'; forecast: WeatherForecast; error?: string }
  | { status: 'error'; forecast?: WeatherForecast; error: string };

export default function Weather() {
  const [query, setQuery] = useState('');
  const [allowLocation, setAllowLocation] = useState(false);
  const locationRequest = useRef(0);
  const [state, setState] = useState<WeatherState>({ status: 'idle' });
  const [matches, setMatches] = useState<WeatherLocationResult[]>([]);
  const [searching, setSearching] = useState(false);

  // A device permission may already be granted. Require a fresh choice on
  // this screen and discard pending coordinates after opt-out or navigation.
  useEffect(
    () => () => {
      locationRequest.current += 1;
    },
    [],
  );

  const handleSearch = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (searching) return;
    setAllowLocation(false);
    const nextQuery = query.trim();
    if (nextQuery.length < 2) {
      setState({ status: 'error', error: 'Enter a town or postal code.' });
      setMatches([]);
      return;
    }

    setSearching(true);
    setState((current) => ({ status: 'loading', forecast: current.forecast }));
    try {
      const results = await searchWeatherLocations(nextQuery);
      setMatches(results);

      if (!results.length) {
        setState({ status: 'error', error: 'No weather match was found for that town or postal code.' });
        return;
      }

      const first = results[0];
      const forecast = await loadWeatherForecast({
        latitude: first.latitude,
        longitude: first.longitude,
        timezone: first.timezone,
        label: [first.name, first.admin1, first.country].filter(Boolean).join(', '),
      });
      setState({ status: 'ready', forecast });
    } catch (error) {
      setState({ status: 'error', error: error instanceof Error ? error.message : 'Weather could not load.' });
    } finally {
      setSearching(false);
    }
  };

  const handleUseMyLocation = () => {
    if (!allowLocation || searching) return;
    const request = ++locationRequest.current;
    if (!navigator.geolocation) {
      setState({ status: 'error', error: 'Geolocation is not available in this browser.' });
      return;
    }

    setSearching(true);
    setState((current) => ({ status: 'loading', forecast: current.forecast }));
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        if (request !== locationRequest.current) return;
        try {
          const forecast = await loadWeatherForecast({
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            label: 'Current location',
          });
          if (request !== locationRequest.current) return;
          setMatches([]);
          setState({ status: 'ready', forecast });
        } catch (error) {
          if (request !== locationRequest.current) return;
          setState({ status: 'error', error: error instanceof Error ? error.message : 'Weather could not load.' });
        } finally {
          if (request === locationRequest.current) setSearching(false);
        }
      },
      (error) => {
        if (request !== locationRequest.current) return;
        setSearching(false);
        setState({ status: 'error', error: error.message || 'Location access was denied.' });
      },
      { enableHighAccuracy: false, maximumAge: 1000 * 60 * 10, timeout: 10000 },
    );
  };

  const forecast = state.forecast;

  return (
    <>
      <PageHeader title="Weather" />
      <Panel title="Ranch forecast">
        <p className="stack-item__copy">
          Open-Meteo receives your search and the coordinates for your forecast. Device location is optional.
        </p>
        <form className="form-grid form-grid--tight" onSubmit={handleSearch}>
          <label className="field-stack field-stack--wide">
            <span className="field-label">Town or postal code</span>
            <input
              className="field-input field-input--wide"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Weatherford, TX"
            />
          </label>
          <div className="inline-actions">
            <button className="button button--primary button--compact" type="submit" disabled={searching}>
              {searching ? 'Loading...' : 'Load weather'}
            </button>
            {forecast ? <Pill tone="blue">{forecast.location.label}</Pill> : null}
          </div>
        </form>
        <div className="inline-actions">
          <label>
            <input
              type="checkbox"
              checked={allowLocation}
              onChange={(event) => {
                const enabled = event.target.checked;
                setAllowLocation(enabled);
                if (!enabled) {
                  locationRequest.current += 1;
                  setSearching(false);
                  setState({ status: 'idle' });
                  setMatches([]);
                }
              }}
              disabled={searching && !allowLocation}
            />{' '}
            Allow device location for this visit
          </label>
          <button
            className="button button--ghost button--compact"
            type="button"
            onClick={handleUseMyLocation}
            disabled={searching || !allowLocation}
          >
            Use my location
          </button>
        </div>
      </Panel>

      {forecast ? (
        <>
          <div className="metric-grid">
            <MetricCard label="Current temp" value={`${forecast.current.temperatureF}°F`} tone="blue" />
            <MetricCard
              label="Rain risk"
              value={`${forecast.today.rainChance}%`}
              tone={forecast.today.rainChance >= 50 ? 'rose' : 'slate'}
            />
            <MetricCard
              label="Wind"
              value={`${forecast.current.windMph} mph`}
              detail={`Gusts ${forecast.current.gustMph} mph`}
              tone={forecast.current.windMph >= 20 ? 'amber' : 'emerald'}
            />
            <MetricCard
              label="UV"
              value={`${forecast.today.uvIndex}`}
              detail={forecast.current.weatherLabel}
              tone={forecast.today.uvIndex >= 8 ? 'amber' : 'slate'}
            />
          </div>

          <div className="detail-grid">
            <Panel title="Today">
              <div className="stack-list">
                <div className="stack-item">
                  <div className="stack-item__top">
                    <div className="stack-item__title">Daily window</div>
                    <Pill tone="blue">{forecast.current.weatherLabel}</Pill>
                  </div>
                  <div className="inline-metrics">
                    <span>High {forecast.today.highF}°F</span>
                    <span>Low {forecast.today.lowF}°F</span>
                    <span>Observed {forecast.current.observedAt}</span>
                  </div>
                </div>
                <div className="stack-item">
                  <div className="inline-metrics">
                    <span>Humidity {forecast.current.humidity}%</span>
                    <span>Precip {forecast.current.precipitationIn} in</span>
                    <span>
                      Sunrise {forecast.today.sunrise || 'N/A'} · Sunset {forecast.today.sunset || 'N/A'}
                    </span>
                  </div>
                </div>
              </div>
            </Panel>

            <Panel title="Ops notes">
              <div className="stack-list">
                <div className="stack-item">
                  <div className="stack-item__title">Turnout</div>
                  <div className="stack-item__copy">{forecast.notes.turnout}</div>
                </div>
                <div className="stack-item">
                  <div className="stack-item__title">Hauling</div>
                  <div className="stack-item__copy">{forecast.notes.hauling}</div>
                </div>
                <div className="stack-item">
                  <div className="stack-item__title">Breeding work</div>
                  <div className="stack-item__copy">{forecast.notes.breeding}</div>
                </div>
              </div>
            </Panel>
          </div>

          <Panel title="Next 12 hours">
            <div className="weather-hour-grid">
              {forecast.next12Hours.map((hour) => (
                <div key={hour.time} className="weather-hour-card">
                  <div className="weather-hour-card__time">{hour.time}</div>
                  <div className="weather-hour-card__temp">{hour.temperatureF}°</div>
                  <div className="weather-hour-card__meta">{hour.weatherLabel}</div>
                  <div className="weather-hour-card__meta">{hour.rainChance}% rain</div>
                  <div className="weather-hour-card__meta">{hour.windMph} mph wind</div>
                </div>
              ))}
            </div>
          </Panel>
        </>
      ) : (
        <Panel title="Forecast">
          <EmptyState
            title={state.status === 'loading' ? 'Loading weather' : 'No forecast yet'}
            description={state.error || 'Search by town or postal code to see the forecast.'}
          />
        </Panel>
      )}

      {matches.length > 1 ? (
        <Panel title="Location matches">
          <div className="stack-list">
            {matches.slice(1).map((match) => (
              <button
                disabled={searching}
                key={`${match.id}-${match.latitude}-${match.longitude}`}
                type="button"
                className="stack-item stack-item--interactive"
                onClick={async () => {
                  setAllowLocation(false);
                  setSearching(true);
                  try {
                    const nextForecast = await loadWeatherForecast({
                      latitude: match.latitude,
                      longitude: match.longitude,
                      timezone: match.timezone,
                      label: [match.name, match.admin1, match.country].filter(Boolean).join(', '),
                    });
                    setState({ status: 'ready', forecast: nextForecast });
                  } catch (error) {
                    setState({
                      status: 'error',
                      error: error instanceof Error ? error.message : 'Weather could not load.',
                    });
                  } finally {
                    setSearching(false);
                  }
                }}
              >
                <div className="stack-item__title">
                  {[match.name, match.admin1, match.country].filter(Boolean).join(', ')}
                </div>
                <div className="stack-item__copy">
                  {match.latitude.toFixed(3)}, {match.longitude.toFixed(3)}
                </div>
              </button>
            ))}
          </div>
        </Panel>
      ) : null}
    </>
  );
}
