const image = (name) => "/website-media/" + name + ".webp";

export const websiteStarter = {
  home: {
    title: "For the moments you’ll want to keep",
    body: "Wedding, event and portrait photography.",
    images: [image("courtyard-wedding")],
  },
  about: {
    title: "A little about the studio",
    body: "We photograph the moments that make an event feel like yours, from the big celebrations to the quiet exchanges in between. Share what you’re planning and we’ll help you choose the coverage that fits.",
    images: [],
  },
  services: {
    title: "What we photograph",
    body: "Weddings and celebrations\nEvent photography and film\nIndividual and family portraits",
    images: [],
  },
  portfolio: {
    title: "Photography portfolio",
    body: "Illustrative images. Replace these with photographs from your studio’s portfolio.",
    images: [image("studio-portrait"), image("garland-ceremony"), image("courtyard-wedding")],
  },
  packages: {
    title: "Find the right coverage",
    body: "Explore the available packages or enquire about coverage for your event.",
    images: [],
  },
  gallery: {
    title: "Your photos, always within reach",
    body: "Each booking has a private client gallery. Sign in to view your photographs and follow your album through to delivery.",
    images: [],
  },
  enquiry: {
    title: "Tell us what you’re planning",
    body: "Share your event date and the kind of coverage you have in mind.",
    images: [],
  },
};
