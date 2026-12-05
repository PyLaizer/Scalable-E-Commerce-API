import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes, Types } from 'mongoose';

@Schema({ _id: false })
export class ProductImage {
  @Prop({ required: true, trim: true })
  key!: string;

  @Prop({ required: true, trim: true })
  url!: string;

  @Prop({ trim: true })
  alt?: string;

  @Prop({ default: false })
  isPrimary!: boolean;
}

export const ProductImageSchema = SchemaFactory.createForClass(ProductImage);

@Schema({ timestamps: true, collection: 'products' })
export class Product {
  @Prop({ required: true, unique: true, trim: true })
  sku!: string;

  @Prop({ required: true, trim: true })
  name!: string;

  @Prop({ required: true, unique: true, lowercase: true, trim: true })
  slug!: string;

  @Prop({ required: true, trim: true })
  description!: string;

  @Prop({ required: true, min: 0 })
  priceCents!: number;

  @Prop({ required: true, default: 'USD', uppercase: true, trim: true })
  currency!: string;

  @Prop({ type: Types.ObjectId, ref: 'Category', required: true, index: true })
  categoryId!: Types.ObjectId;

  @Prop({ type: SchemaTypes.Mixed, default: () => ({}) })
  attributes!: Record<string, string | number | boolean>;

  @Prop({ type: [ProductImageSchema], default: () => [] })
  images!: ProductImage[];

  @Prop({ required: true, min: 0, default: 0 })
  stockQuantity!: number;

  @Prop({ required: true, min: 0, default: 0 })
  reservedQuantity!: number;

  @Prop({ default: true })
  isActive!: boolean;

  createdAt?: Date;
  updatedAt?: Date;
}

export type ProductDocument = HydratedDocument<Product>;

export const ProductSchema = SchemaFactory.createForClass(Product);

ProductSchema.index({ name: 'text', description: 'text', sku: 'text' });
ProductSchema.index({ categoryId: 1, priceCents: 1, isActive: 1 });
