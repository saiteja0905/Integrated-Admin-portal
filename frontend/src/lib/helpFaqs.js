// Frequently Asked Questions shown in the Help Center: 15 for customers and 15 for workers.
// Every answer describes how the app works today: when a feature changes, update its answer here.
// Text between ** marks is a button or label on screen and is shown in bold.

const CUSTOMER_FAQS = [
  {
    q: 'How do I create an account on Sanyuth?',
    a: 'On the Customer Portal page, open **Create Account**. Enter your name, phone number and password. Then click **Create Customer Account**.'
  },
  {
    q: 'How can I find a worker?',
    a: 'Click **Post Job** and describe the work you need. Workers who are interested will apply or send you their price. You then choose the worker you want.'
  },
  {
    q: 'What types of workers can I hire?',
    a: 'You can hire workers for plumbing, electrical work, carpentry, painting, cleaning, repair, construction, moving and loading, and daily wage work. Describe the work clearly when you post a job, so that the right workers can find it.'
  },
  {
    q: 'How do I post a job?',
    a: 'Click **Post Job** in the menu and choose the job type and category. Write what work you need, and add the time and the work location. For a Daily Job, enter the amount you will pay. For a Contractual Job, choose who will provide the materials and enter the bidding time.'
  },
  {
    q: 'Can I hire a worker for one day or for a longer project?',
    a: 'Yes, you can do both. For a single day or a small job, choose **Daily Job** and enter a fixed amount. For a longer project, choose **Contractual Job**, and workers will send you their price.'
  },
  {
    q: 'How can I view my posted jobs?',
    a: 'Click **My Jobs** in the menu. You will see the jobs you posted and their status. Click **View Details** to open a job.'
  },
  {
    q: 'How can I see the workers available for my job?',
    a: 'Open **My Jobs** and click **View Details** on the job. For a Daily Job, open the **Applicants** tab. For a Contractual Job, open the **Bids** tab and click a bid to see its full details.'
  },
  {
    q: 'How do I know about a worker\'s skills?',
    a: 'For a Contractual Job, each bid shows the worker\'s main skill and price. Click the bid to see their photo, city, rating and full quotation. For a Daily Job, you can see the worker\'s name, star rating and message.'
  },
  {
    q: 'How do I choose a worker?',
    a: 'For a Daily Job, open the **Applicants** tab and click **Hire This Worker**. For a Contractual Job, open the **Bids** tab and click a bid to see its full details. You can hire as soon as you get a bid you like, even before the bidding time ends. Click **Hire This Worker** there and confirm. The worker has 3 hours to accept.'
  },
  {
    q: 'How do I know whether my job has been assigned?',
    a: 'Open **My Jobs** and look at the status of the job. It shows **Assigned** after a worker gets the job. For a Contractual Job, you also get a notification when the worker accepts.'
  },
  {
    q: 'How can I contact a worker?',
    a: 'You can message a worker after the job is assigned to them. Click **Messages** in the menu and choose the job. You can also click **Message** on the job page.'
  },
  {
    q: 'Where can I see updates about my job?',
    a: 'Click the bell icon at the top of the page. It shows your latest updates, such as new applications and quotations. You can also check the status of each job in **My Jobs**.'
  },
  {
    q: 'How do I pay the worker?',
    a: 'When the work is finished, open the job and click **Complete & Pay**. Choose **Cash on Delivery (COD)**, give the cash to the worker and click **Pay**. The job is then marked as completed. You can use UPI or card only if they are available there.'
  },
  {
    q: 'How do I add the work location for my job?',
    a: 'In the last step of **Post Job**, search for the work location and pick a suggestion. Check the pin on the map, drag it to the exact spot if needed, then click **Confirm Location**. Workers see only the approximate area until you hire someone; only the hired worker sees the exact address.'
  },
  {
    q: 'How do I get help if I have a problem?',
    a: 'Choose your problem in the Get Help section on this page, and AI Support will guide you. You can also click **Create a support ticket** to write to our team. You will see their reply in **My Tickets**.'
  }
];

const WORKER_FAQS = [
  {
    q: 'How do I register as a worker on Sanyuth?',
    a: 'On the Worker Portal page, open **Join as Worker**. Enter your name, phone number and password, then click **Register as Service Worker**. After that, fill in your worker profile.'
  },
  {
    q: 'How do I complete my worker profile?',
    a: 'After you register, the profile form opens. Add your photo, worker type, skills, experience, city and work area. If you own or work at a shop, add the shop details too. Check everything and click **Create Profile**.'
  },
  {
    q: 'How can I update my worker profile?',
    a: 'Click **Profile** in the menu, then click **Edit Profile**. Change your details and click **Save Changes**. Your worker type, designation and shop name cannot be changed here.'
  },
  {
    q: 'How do I verify my identity?',
    a: 'Click **Identity Verification** in the menu. Enter your Aadhaar number, add your Labour Certificate (PDF) and a live photo, and submit them. Our team checks them and then arranges an in-person check. You can see the status on the same page.'
  },
  {
    q: 'How can I find available jobs?',
    a: 'Click **Find Jobs** in the menu to see all open jobs. You can search the list, or filter it by job type and category. Click **Details** to read more about a job.'
  },
  {
    q: 'How do I know which jobs are suitable for me?',
    a: 'In **Find Jobs**, search for your type of work, such as plumbing or painting. Click **Details** to check the work, place and time. Apply only if the job suits you.'
  },
  {
    q: 'How can I apply for a job?',
    a: 'Open **Find Jobs** and click **Apply Now** on the Daily Job you want. Your application goes to the customer. For a Contractual Job, you send a quotation instead.'
  },
  {
    q: 'How do I submit a quotation for a project?',
    a: 'Open the Contractual Job and click **Submit Your Bid**. Enter your total price, the time you need and the work you will do. Click **Review Bid**, check everything and click **Submit Bid**. You cannot change it after that.'
  },
  {
    q: 'Where can I see my submitted applications and bids?',
    a: 'Click **My Applications** in the menu. You will see the jobs you applied for and the quotations you sent. The status is shown next to each one.'
  },
  {
    q: 'How do I know if a customer has selected me?',
    a: 'You will get a notification in the app. Click the bell icon at the top of the page to see it. You can also check the status of the job in **My Applications**.'
  },
  {
    q: 'How do I accept a job?',
    a: 'For a Daily Job, you do not need to accept. The job is yours as soon as the customer hires you. For a Contractual Job, open the job after you are selected and click **Accept Job** within 3 hours.'
  },
  {
    q: 'How can I communicate with a customer?',
    a: 'You can message a customer after the job is assigned to you. Click **Messages** in the menu and choose the job. You can also click **Message** on the job page.'
  },
  {
    q: 'Where can I see my job updates?',
    a: 'Click the bell icon at the top of the page to see your latest updates. You can also open **My Applications** to check the status of your applications and quotations.'
  },
  {
    q: 'How do I get paid?',
    a: 'The customer pays you when the work is finished. If it is a cash payment, take the money directly from the customer. You get a notification when the customer records the payment.'
  },
  {
    q: 'How can I get help if I have a problem?',
    a: 'Choose your problem in the Get Help section on this page, and AI Support will guide you. You can also click **Create a support ticket** to write to our team. You will see their reply in **My Tickets**.'
  }
];

// Only the list for the signed-in user's role is ever used
export const FAQS_BY_ROLE = { customer: CUSTOMER_FAQS, worker: WORKER_FAQS };
