import { Link } from 'react-router-dom';
import bodyMapPNG from '../assets/body-map.png';
import { LEFT_SERVICES, RIGHT_SERVICES } from '../data/services.js';
import { useAsync } from '../hooks/useAsync';
import { businessService } from '../services/businessService';
import { usePageMeta } from '../hooks/usePageMeta.js';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

function ServiceBlurb({ name, description }) {
  return (
    <div className="service-blurb">
      <h2 className="service-blurb__name">{name}</h2>
      <p className="service-blurb__description">{description}</p>
    </div>
  );
}

export default function ServicesPage() {
  usePageMeta('Services', 'Deep tissue, myofascial work, trigger point therapy, assisted stretching and kinesiology taping, tailored to each session, in Newton, MA. Session lengths and prices.');
  const { data } = useAsync(() => businessService.getServices());
  const sessions = data?.data ?? [];

  return (
    <div className="page page--services">
      <div className="services__intro">
        <h1 className="services__heading">Our Services</h1>
        <p className="services__tagline">
          Every session is tailored to you. Your therapist combines whichever techniques will
          help most, adjusting as the session goes, <strong>at no extra charge</strong>.
        </p>
        <p className="services__tagline">
          If there&rsquo;s a bodywork service you&rsquo;d find helpful that isn&rsquo;t listed
          here, <strong>let us know when you book</strong> and we&rsquo;ll do our best to
          accommodate you.
        </p>
      </div>

      <div className="services__graphic">
        <div className="services__col services__col--left">
          {LEFT_SERVICES.map((s) => (
            <ServiceBlurb key={s.name} {...s} />
          ))}
        </div>

        <div className="services__body-map">
          {/* Decorative brand illustration, not a diagram of treatment areas. */}
          <img src={bodyMapPNG} alt="" />
        </div>

        <div className="services__col services__col--right">
          {RIGHT_SERVICES.map((s) => (
            <ServiceBlurb key={s.name} {...s} />
          ))}
        </div>
      </div>

      <section className="services__pricing" aria-labelledby="services-pricing-heading">
        <h2 id="services-pricing-heading" className="services__pricing-heading">
          Session lengths &amp; pricing
        </h2>
        {sessions.length > 0 && (
          <ul className="services__pricing-list">
            {sessions.map((s) => (
              <li key={s.id} className="services__pricing-item">
                <span className="services__pricing-duration">{s.durationMinutes} minutes</span>
                <span className="services__pricing-price">{usd.format(s.priceCents / 100)}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="services__tagline">
          Every session includes any of the techniques above.
        </p>
        <Link to="/booking" className="btn btn--primary services__cta">Book Now</Link>
      </section>
    </div>
  );
}
