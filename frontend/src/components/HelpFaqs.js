import React from 'react';
import { HelpCircle } from 'lucide-react';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion';
import { FAQS_BY_ROLE } from '../lib/helpFaqs';

// **Button names** are written in bold
const FaqText = ({ text }) => text.split('**').map((part, i) => (
  i % 2 ? <strong key={i} className="font-semibold text-gray-900">{part}</strong> : <React.Fragment key={i}>{part}</React.Fragment>
));

// Help Center FAQ section. Customers get only the customer questions and workers only the worker questions.
export const HelpFaqs = ({ role }) => {
  const faqs = FAQS_BY_ROLE[role];
  if (!faqs) return null;

  return (
    <section aria-labelledby="faq-heading" className="mt-8 bg-white rounded-lg shadow-sm border p-4 sm:p-6" data-testid="help-faqs">
      <div className="flex items-center">
        <HelpCircle className="w-5 h-5 text-orange-600 mr-2 flex-shrink-0" />
        <h2 id="faq-heading" className="text-lg font-semibold text-gray-900">Frequently Asked Questions</h2>
      </div>
      <p className="text-sm text-gray-600 mt-1 mb-2">Find answers to common questions about using Sanyuth.</p>

      <Accordion key={role} type="single" collapsible>
        {faqs.map((item) => (
          <AccordionItem key={item.q} value={item.q} className="border-gray-200 last:border-b-0" data-testid="faq-item">
            <AccordionTrigger className="gap-4 py-3.5 text-gray-900 hover:text-orange-700 hover:no-underline rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 data-[state=open]:text-orange-700">
              {item.q}
            </AccordionTrigger>
            <AccordionContent className="pr-8 text-gray-700 leading-relaxed">
              <p><FaqText text={item.a} /></p>
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </section>
  );
};
